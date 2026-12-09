import { listPipelineJobs, listPipelineJobsSchema } from './tools/list_pipeline_jobs.js';
import { listProjectPipelines, listProjectPipelinesSchema } from './tools/list_project_pipelines.js';
import {
  getMrApprovalContext,
  getMrApprovalContextSchema,
  approveMrRevisionChecked,
  approveMrRevisionCheckedSchema,
} from './tools/controlled_approval.js';
import http from 'node:http';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { storage, log } from './utils/logger.js';
import { GitLabClient } from './gitlab/client.js';

// Import tools
import { listOpenMrs, listOpenMrsSchema } from './tools/list_open_mrs.js';
import { getMrDetails, getMrDetailsSchema } from './tools/get_mr_details.js';
import { getMrDiff, getMrDiffSchema } from './tools/get_mr_diff.js';
import {
  getGitLabWriteContext,
  getGitLabWriteContextSchema,
  getMrDiffVersionFile,
  getMrDiffVersionFileSchema,
  getMrDiscussion,
  getMrDiscussionSchema,
  createMrInlineDiscussion,
  createMrInlineDiscussionSchema,
} from './tools/controlled_discussions.js';
import { getSourceFile, getSourceFileSchema } from './tools/get_source_file.js';
import { postReviewComment, postReviewCommentSchema } from './tools/post_review_comment.js';
import {
  createMrDraftComment,
  createMrDraftCommentSchema,
} from './tools/create_mr_draft_comment.js';
import { getMrNotes, getMrNotesSchema } from './tools/get_mr_notes.js';
import { approveMr, approveMrSchema } from './tools/approve_mr.js';
import { searchMrs, searchMrsSchema } from './tools/search_mrs.js';
import { getMrsByIssue, getMrsByIssueSchema } from './tools/get_mrs_by_issue.js';
import { getMrReviewContext, getMrReviewContextSchema } from './tools/get_mr_review_context.js';
import {
  getMrReviewContextPage,
  getMrReviewContextPageSchema,
} from './tools/get_mr_review_context_page.js';
import {
  getMrNotesPage,
  getMrNotesPageSchema,
  getMrNote,
  getMrNoteSchema,
  createMrInternalNote,
  createMrInternalNoteSchema,
} from './tools/mr_note_operations.js';

import {
  createMrDiscussionReply,
  createMrDiscussionReplySchema,
} from './tools/create_mr_discussion_reply.js';
import { resolveMrDiscussion, resolveMrDiscussionSchema } from './tools/resolve_mr_discussion.js';

const PORT = Number(process.env.PORT) || 3000;
const IS_STDIO = process.argv.includes('--stdio');
const capabilityProfile = process.env.MCP_CAPABILITY_PROFILE ?? 'reviewer';
if (
  ![
    'legacy',
    'interactive',
    'reviewer',
    'state_writer',
    'review_publisher',
    'discussion_writer',
    'mr_approver',
  ].includes(capabilityProfile)
) {
  throw new Error('Unknown MCP_CAPABILITY_PROFILE');
}

/** Maximum ms to wait for an MCP per-request response before giving up. */
const MCP_RESPONSE_TIMEOUT_MS = 30_000;
const MAX_MCP_REQUEST_BYTES = 256 * 1024;

// --- Global error handlers ---
process.on('unhandledRejection', (reason) => {
  log.error(
    'Unhandled Promise rejection — terminating',
    reason instanceof Error ? reason : { reason: String(reason) },
  );
  process.exit(1);
});

process.on('uncaughtException', (error) => {
  log.error('Uncaught exception — terminating', error);
  process.exit(1);
});

function getMcpAuthToken(): string {
  const tokenPath = '/run/secrets/mcp_auth_token';
  const localPath = './.secrets/mcp_auth_token';

  if (fs.existsSync(tokenPath)) {
    return fs.readFileSync(tokenPath, 'utf8').trim();
  }
  if (fs.existsSync(localPath)) {
    return fs.readFileSync(localPath, 'utf8').trim();
  }
  if (process.env.MCP_AUTH_TOKEN) {
    return process.env.MCP_AUTH_TOKEN;
  }

  if (process.env.NODE_ENV === 'production') {
    log.error(
      'MCP_AUTH_TOKEN not configured. Refusing to start in production without a proper token.',
    );
    process.exit(1);
  }

  log.warn(
    'MCP_AUTH_TOKEN not found — using insecure default "dev-token". DO NOT use in production!',
  );
  return 'dev-token';
}

const MCP_AUTH_TOKEN = getMcpAuthToken();

/**
 * Common tool registration for both transports.
 * Adding a new tool only requires a single entry here — no other files change.
 */
function registerTools(mcpServer: McpServer, gitlabClient: GitLabClient) {
  mcpServer.tool(
    'list_pipeline_jobs',
    'List pipeline jobs including retries',
    listPipelineJobsSchema.shape,
    (args) => listPipelineJobs(gitlabClient, args),
  );
  mcpServer.tool(
    'list_project_pipelines',
    'Find push pipelines for an exact project ref and commit SHA',
    listProjectPipelinesSchema.shape,
    (args) => listProjectPipelines(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_approval_context',
    'Read actual approval identity, rules, settings and revision',
    getMrApprovalContextSchema.shape,
    (args) => getMrApprovalContext(gitlabClient, args),
  );
  if (
    ['mr_approver', 'interactive'].includes(capabilityProfile) &&
    process.env.GITLAB_APPROVAL_WRITE_ENABLED === 'true'
  ) {
    mcpServer.tool(
      'approve_mr_revision_checked',
      'Approve reviewed SHA with GitLab readback',
      approveMrRevisionCheckedSchema.shape,
      (args) => approveMrRevisionChecked(gitlabClient, args),
    );
  }
  mcpServer.tool('list_open_mrs', 'List open merge requests', listOpenMrsSchema.shape, (args) =>
    listOpenMrs(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_details',
    'Get details of a specific merge request',
    getMrDetailsSchema.shape,
    (args) => getMrDetails(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_review_context',
    'Read MR diff-version metadata, commits, discussions, and current target HEAD without modifying GitLab',
    getMrReviewContextSchema.shape,
    (args) => getMrReviewContext(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_review_context_page',
    'Read bounded MR review context sections with continuation and snapshot checks',
    getMrReviewContextPageSchema.shape,
    (args) => getMrReviewContextPage(gitlabClient, args),
  );
  mcpServer.tool(
    'get_gitlab_write_context',
    'Read current token identity, effective project membership and MR revision',
    getGitLabWriteContextSchema.shape,
    (args) => getGitLabWriteContext(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_diff_version_file',
    'Read one file patch from the current MR diff version',
    getMrDiffVersionFileSchema.shape,
    (args) => getMrDiffVersionFile(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_discussion',
    'Read one complete MR discussion by ID',
    getMrDiscussionSchema.shape,
    (args) => getMrDiscussion(gitlabClient, args),
  );
  if (
    (capabilityProfile === 'legacy' || capabilityProfile === 'review_publisher') &&
    process.env.GITLAB_INLINE_DISCUSSION_WRITE_ENABLED === 'true'
  ) {
    mcpServer.tool(
      'create_mr_inline_discussion',
      'Create a revision-checked inline MR discussion',
      createMrInlineDiscussionSchema.shape,
      (args) => createMrInlineDiscussion(gitlabClient, args),
    );
  }
  if (
    capabilityProfile === 'discussion_writer' &&
    process.env.GITLAB_DISCUSSION_WRITE_ENABLED === 'true'
  ) {
    mcpServer.tool(
      'create_mr_discussion_reply',
      'Reply to an existing revision-checked discussion with duplicate control and read-after-write verification',
      createMrDiscussionReplySchema.shape,
      (args) => createMrDiscussionReply(gitlabClient, args),
    );
    mcpServer.tool(
      'resolve_mr_discussion',
      'Resolve an existing revision-checked discussion and verify its final status',
      resolveMrDiscussionSchema.shape,
      (args) => resolveMrDiscussion(gitlabClient, args),
    );
  }
  mcpServer.tool(
    'get_mr_diff',
    'Get unified diff of a merge request',
    getMrDiffSchema.shape,
    (args) => getMrDiff(gitlabClient, args),
  );
  mcpServer.tool(
    'get_source_file',
    'Get content of a file from repository',
    getSourceFileSchema.shape,
    (args) => getSourceFile(gitlabClient, args),
  );
  if (capabilityProfile === 'legacy') {
    mcpServer.tool(
      'post_review_comment',
      'Post a comment to a merge request',
      postReviewCommentSchema.shape,
      (args) => postReviewComment(gitlabClient, args),
    );
    mcpServer.tool(
      'create_mr_draft_comment',
      'Save an unpublished draft comment on a merge request',
      createMrDraftCommentSchema.shape,
      (args) => createMrDraftComment(gitlabClient, args),
    );
  }
  mcpServer.tool(
    'get_mr_notes',
    'Get comments/notes from a merge request',
    getMrNotesSchema.shape,
    (args) => getMrNotes(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_notes_page',
    'Read one complete MR notes API page with pagination metadata',
    getMrNotesPageSchema.shape,
    (args) => getMrNotesPage(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mr_note',
    'Read one MR note by GitLab note ID',
    getMrNoteSchema.shape,
    (args) => getMrNote(gitlabClient, args),
  );
  // Writer capability requires a separate opt-in connection and external tool allowlist.
  if (
    (capabilityProfile === 'legacy' || capabilityProfile === 'state_writer') &&
    process.env.GITLAB_INTERNAL_NOTE_WRITE_ENABLED === 'true'
  ) {
    mcpServer.tool(
      'create_mr_internal_note',
      'Create an explicitly internal MR note',
      createMrInternalNoteSchema.shape,
      (args) => createMrInternalNote(gitlabClient, args),
    );
  }
  if (capabilityProfile === 'legacy') {
    mcpServer.tool('approve_mr', 'Approve a merge request', approveMrSchema.shape, (args) =>
      approveMr(gitlabClient, args),
    );
  }
  mcpServer.tool(
    'search_mrs',
    'Search merge requests by text, task number, author, assignee, labels or branch',
    searchMrsSchema.shape,
    (args) => searchMrs(gitlabClient, args),
  );
  mcpServer.tool(
    'get_mrs_by_issue',
    'Get merge requests explicitly linked to a GitLab issue',
    getMrsByIssueSchema.shape,
    (args) => getMrsByIssue(gitlabClient, args),
  );
}

if (IS_STDIO) {
  // --- STDIO MODE (for Perplexity, Claude Desktop, etc.) ---
  const mcpServer = new McpServer({
    name: 'gitlab-mcp-server',
    version: '1.0.0',
  });

  const gitlabClient = new GitLabClient();
  registerTools(mcpServer, gitlabClient);

  const transport = new StdioServerTransport();

  mcpServer
    .connect(transport)
    .then(() => {
      log.info('GitLab MCP Server running in STDIO mode');
    })
    .catch((error) => {
      log.error('Failed to start STDIO transport', error);
      process.exit(1);
    });
} else {
  // --- HTTP MODE (stateless per-request McpServer, shared GitLabClient) ---
  //
  // GitLabClient is intentionally shared across requests:
  //  - Token is read once and cached in memory (avoids repeated synchronous fs I/O)
  //  - Token bucket state is shared, providing correct global rate limiting
  //  - Per-request McpServer instantiation is kept for CVE-2026-25536 mitigation
  const sharedGitlabClient = new GitLabClient();

  const server = http.createServer(async (req, res) => {
    // Health check (no auth required)
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: '1.0.0' }));
      return;
    }

    const correlationId = (req.headers['x-correlation-id'] as string) || randomUUID();

    await storage.run({ correlationId }, async () => {
      try {
        // Auth check
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith('Bearer ') || authHeader.substring(7) !== MCP_AUTH_TOKEN) {
          log.warn('Unauthorized request');
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }

        if (req.method !== 'POST') {
          res.writeHead(405).end();
          return;
        }

        // Validate Content-Type before attempting to parse
        const contentType = req.headers['content-type'] ?? '';
        if (!contentType.includes('application/json')) {
          res.writeHead(415, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Content-Type must be application/json' }));
          return;
        }

        // Read body
        const buffers: Buffer[] = [];
        let bodyBytes = 0;
        for await (const chunk of req) {
          bodyBytes += (chunk as Buffer).length;
          if (bodyBytes > MAX_MCP_REQUEST_BYTES) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'MCP request body exceeds size limit' }));
            return;
          }
          buffers.push(chunk as Buffer);
        }
        const body = Buffer.concat(buffers).toString();

        if (!body) {
          res.writeHead(400).end();
          return;
        }

        let request: unknown;
        try {
          request = JSON.parse(body);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }
        log.info(
          `Received MCP request: ${(request as Record<string, unknown>)['method'] ?? 'unknown'}`,
        );

        // Create per-request McpServer instance (CVE-2026-25536 mitigation)
        const mcpServer = new McpServer({
          name: 'gitlab-mcp-server',
          version: '1.0.0',
        });

        registerTools(mcpServer, sharedGitlabClient);

        // Handle request via inline transport; fail-safe with explicit timeout
        const responsePromise = new Promise<JSONRPCMessage>((resolve, reject) => {
          const timeoutId = setTimeout(
            () => reject(new Error(`MCP response timeout after ${MCP_RESPONSE_TIMEOUT_MS}ms`)),
            MCP_RESPONSE_TIMEOUT_MS,
          );

          const transport: Transport = {
            async start() {},
            async send(message: JSONRPCMessage) {
              clearTimeout(timeoutId);
              resolve(message);
            },
            async close() {},
          };

          mcpServer
            .connect(transport)
            .then(() => {
              if (transport.onmessage) {
                transport.onmessage(request as JSONRPCMessage);
              }
            })
            .catch((error: unknown) => {
              clearTimeout(timeoutId);
              reject(error);
            });
        });

        const response = await responsePromise;

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(response));
      } catch (error) {
        log.error('Request failed', error);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          }),
        );
      }
    });
  });

  // Graceful shutdown — allow in-flight requests to finish before exiting
  const shutdown = (signal: string) => {
    log.info(`Received ${signal}, shutting down gracefully…`);
    server.close(() => {
      log.info('HTTP server closed. Exiting.');
      process.exit(0);
    });
    // Force exit after 10 s if connections don't drain
    setTimeout(() => {
      log.error('Forced shutdown after drain timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  server.listen(PORT, '0.0.0.0', () => {
    log.info(`GitLab MCP Server listening on port ${PORT}`);
  });
}
