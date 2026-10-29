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
        MCP_CAPABILITY_PROFILE: profile,
        GITLAB_DISCUSSION_WRITE_ENABLED: enabled,
        MCP_AUTH_TOKEN: 'offline-profile-test',
        LOG_LEVEL: 'fatal',
      },
    });
    try {
      await client.connect(transport);
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names.filter((name) => discussionTools.includes(name))).toEqual(expected);
      expect(names).toContain('get_mr_discussion');
      if (profile === 'discussion_writer') {
        expect(names).not.toContain('approve_mr');
        expect(names).not.toContain('create_mr_internal_note');
        expect(names).not.toContain('create_mr_inline_discussion');
      }
      if (!expected.length) {
        const result = await client.callTool({ name: 'create_mr_discussion_reply', arguments: {} });
        expect(result.isError).toBe(true);
      }
    } finally {
      await client.close();
    }
  });
});
