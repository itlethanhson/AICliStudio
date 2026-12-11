import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteMcpServer,
  getDefaultMcpPaths,
  listMcpServers,
  syncMcpServer,
  toggleMcpServer,
  upsertMcpServer,
  type McpPaths,
} from '../../server/src/services/mcpService.js';

describe('mcpService', () => {
  let tmpHome: string;
  let paths: McpPaths;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-mcp-test-'));
    paths = getDefaultMcpPaths(tmpHome);
  });

  afterEach(() => {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('reads, masks secrets, preserves existing keys in .claude.json and config.toml, and toggles Claude via disabled store', () => {
    fs.mkdirSync(path.dirname(paths.agy), { recursive: true });
    fs.writeFileSync(
      paths.agy,
      JSON.stringify(
        {
          mcpServers: {
            figma: {
              command: 'npx',
              args: ['-y', 'figma-developer-mcp'],
              env: { FIGMA_API_KEY: 'figd_super_secret_token_9999', MODE: 'dev' },
            },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    fs.writeFileSync(
      paths.claude,
      JSON.stringify(
        {
          userID: 'keep-me-123',
          projects: { 'd:/proj': { trust: true } },
          mcpServers: {
            figma: {
              type: 'stdio',
              command: 'npx',
              args: ['-y', 'figma-developer-mcp'],
              env: { FIGMA_API_KEY: 'figd_super_secret_token_9999' },
            },
          },
        },
        null,
        2
      ),
      'utf8'
    );

    fs.mkdirSync(path.dirname(paths.codex), { recursive: true });
    fs.writeFileSync(
      paths.codex,
      [
        '[model_providers.hhtech]',
        'base_url = "https://example.test/v1"',
        '',
        '[mcp_servers.chrome_devtools]',
        'command = "npx"',
        'args = ["-y", "chrome-devtools-mcp@latest"]',
        '',
        "[projects.'d:\\\\rbwstack\\\\www\\\\tool\\\\aiclistudio']",
        'trust_level = "trusted"',
        '',
      ].join('\n'),
      'utf8'
    );

    const listed = listMcpServers(paths);
    const figma = listed.servers.find((s) => s.name === 'figma');
    expect(figma).toBeDefined();
    expect(figma?.envMasked.FIGMA_API_KEY).toContain('••••');
    expect(figma?.envMasked.MODE).toBe('dev');
    expect(figma?.scopes.agy).toEqual({ installed: true, enabled: true });
    expect(figma?.scopes.claude).toEqual({ installed: true, enabled: true });
    expect(figma?.scopes.codex).toEqual({ installed: false, enabled: false });

    // Edit figma with masked secret -> real secret must be preserved!
    upsertMcpServer(
      {
        name: 'figma',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'figma-developer-mcp', '--stdio'],
        env: { FIGMA_API_KEY: figma!.envMasked.FIGMA_API_KEY, MODE: 'prod' },
        scopes: ['agy'],
      },
      paths
    );
    const agyRaw = JSON.parse(fs.readFileSync(paths.agy, 'utf8'));
    expect(agyRaw.mcpServers.figma.env.FIGMA_API_KEY).toBe('figd_super_secret_token_9999');
    expect(agyRaw.mcpServers.figma.env.MODE).toBe('prod');

    // Sync figma from agy to codex (preserves existing codex sections)
    syncMcpServer('figma', 'agy', ['codex'], paths);
    const codexRaw = fs.readFileSync(paths.codex, 'utf8');
    expect(codexRaw).toContain('[model_providers.hhtech]');
    expect(codexRaw).toContain("[projects.'d:\\\\rbwstack\\\\www\\\\tool\\\\aiclistudio']");
    expect(codexRaw).toContain('[mcp_servers.figma]');
    expect(codexRaw).toContain('FIGMA_API_KEY = "figd_super_secret_token_9999"');

    // Toggle Claude OFF -> moves entry out of .claude.json while keeping userID & projects
    toggleMcpServer('figma', 'claude', false, paths);
    const claudeAfterOff = JSON.parse(fs.readFileSync(paths.claude, 'utf8'));
    expect(claudeAfterOff.userID).toBe('keep-me-123');
    expect(claudeAfterOff.projects['d:/proj'].trust).toBe(true);
    expect(claudeAfterOff.mcpServers.figma).toBeUndefined();

    // Toggle Claude ON -> restores entry with original secret
    toggleMcpServer('figma', 'claude', true, paths);
    const claudeAfterOn = JSON.parse(fs.readFileSync(paths.claude, 'utf8'));
    expect(claudeAfterOn.mcpServers.figma.env.FIGMA_API_KEY).toBe('figd_super_secret_token_9999');
  });

  it('imports JSON snippet and deletes MCP cleanly across all scopes', () => {
    const res = upsertMcpServer(
      {
        scopes: ['agy', 'claude', 'codex'],
        jsonSnippet: JSON.stringify({
          mcpServers: {
            memory: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
          },
        }),
      },
      paths
    );
    expect(res.saved).toEqual(['memory']);
    const mem = res.servers.find((s) => s.name === 'memory');
    expect(mem?.scopes.agy.enabled).toBe(true);
    expect(mem?.scopes.claude.enabled).toBe(true);
    expect(mem?.scopes.codex.enabled).toBe(true);

    const afterDel = deleteMcpServer('memory', ['agy', 'claude', 'codex'], paths);
    expect(afterDel.servers.find((s) => s.name === 'memory')).toBeUndefined();
  });
});
