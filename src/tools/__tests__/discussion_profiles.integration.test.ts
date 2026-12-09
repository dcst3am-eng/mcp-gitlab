import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const discussionTools = ['create_mr_discussion_reply', 'resolve_mr_discussion'];
describe('discussion capability tool exposure', () => {
  it.each([
    ['reviewer', 'true', []],
    ['state_writer', 'true', []],
    ['review_publisher', 'true', []],
    ['legacy', 'true', []],
    ['discussion_writer', 'false', []],
    ['discussion_writer', 'true', discussionTools],
  ] as const)('enforces profile %s with opt-in %s', async (profile, enabled, expected) => {
    const client = new Client({ name: 'profile-check', version: '1' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/server.ts', '--stdio'],
      stderr: 'pipe',
      env: {
        GITLAB_BASE_URL: 'https://gitlab.example/api/v4',
        GITLAB_ALLOWED_ORIGIN: 'https://gitlab.example',
        MCP_CAPABILITY_PROFILE: profile,
        GITLAB_DISCUSSION_WRITE_ENABLED: enabled,
        MCP_AUTH_TOKEN: 'offline-profile-test',
        LOG_LEVEL: 'fatal',
      },
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names.filter((name) => discussionTools.includes(name))).toEqual(expected);
      expect(names).toContain('get_mr_discussion');
      expect(tools.find(({ name }) => name === 'list_project_pipelines')).toMatchObject({
        inputSchema: { required: ['projectId', 'ref', 'sha'] },
      });
      if (profile === 'discussion_writer') {
        expect(names).not.toContain('approve_mr');
        expect(names).not.toContain('create_mr_internal_note');
        expect(names).not.toContain('create_mr_inline_discussion');
      }
      if (!expected.length) {
        const result = await client.callTool({
          name: 'create_mr_discussion_reply',
          arguments: {},
        });
        expect(result.isError).toBe(true);
      }
    } finally {
      await client.close();
    }
  });
});

describe('controlled approval capability exposure', () => {
  it.each([
    ['reviewer', 'true', false],
    ['mr_approver', 'false', false],
    ['mr_approver', 'true', true],
    ['interactive', 'false', false],
    ['interactive', 'true', true],
  ] as const)('%s approval opt-in %s', async (profile, enabled, expected) => {
    const client = new Client({ name: 'approval-profile-check', version: '1' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/server.ts', '--stdio'],
      stderr: 'pipe',
      env: {
        GITLAB_BASE_URL: 'https://gitlab.example/api/v4',
        GITLAB_ALLOWED_ORIGIN: 'https://gitlab.example',
        MCP_CAPABILITY_PROFILE: profile,
        GITLAB_APPROVAL_WRITE_ENABLED: enabled,
        MCP_AUTH_TOKEN: 'offline-profile-test',
        LOG_LEVEL: 'fatal',
      },
    });
    try {
      await client.connect(transport);
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names.includes('approve_mr_revision_checked')).toBe(expected);
      expect(names).toContain('get_mr_approval_context');
      expect(names).not.toContain('approve_mr');
      expect(names).not.toContain('resolve_mr_discussion');
      expect(names).not.toContain('create_mr_internal_note');
    } finally {
      await client.close();
    }
  });
});
