import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getDefaultSyncPaths,
  getSyncStatus,
  pullSyncVault,
  pushSyncVault,
  saveSyncConfig,
} from '../../server/src/services/syncService.js';

describe('syncService (GitHub Vault Sync for Skills & MCP)', () => {
  let rootDir: string;
  let bareRemote: string;
  let machineAHome: string;
  let machineAData: string;
  let machineBHome: string;
  let machineBData: string;

  beforeAll(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-sync-'));
    bareRemote = path.join(rootDir, 'remote.git');
    machineAHome = path.join(rootDir, 'home-a');
    machineAData = path.join(rootDir, 'data-a');
    machineBHome = path.join(rootDir, 'home-b');
    machineBData = path.join(rootDir, 'data-b');

    fs.mkdirSync(bareRemote, { recursive: true });
    execFileSync('git', ['init', '--bare', '-b', 'main'], { cwd: bareRemote, windowsHide: true });

    // Setup Machine A skills + MCP
    const skillDir = path.join(machineAHome, '.agents', 'skills', 'demo-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(skillDir + '/SKILL.md', '---\nname: demo-skill\ndescription: Demo\n---\n# Demo\n', 'utf8');

    const agyMcp = path.join(machineAHome, '.gemini', 'config', 'mcp_config.json');
    fs.mkdirSync(path.dirname(agyMcp), { recursive: true });
    fs.writeFileSync(
      agyMcp,
      JSON.stringify({
        mcpServers: {
          context7: {
            command: 'npx',
            args: ['-y', '@upstash/context7-mcp'],
            env: { CONTEXT7_API_KEY: 'secret-from-a', PUBLIC_FLAG: '1' },
          },
        },
      }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(machineAHome, '.claude.json'),
      JSON.stringify({
        oauthAccount: 'should-not-sync',
        mcpServers: {
          demo: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer topsecret' } },
        },
      }),
      'utf8'
    );

    const codexToml = path.join(machineAHome, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(codexToml), { recursive: true });
    fs.writeFileSync(
      codexToml,
      'model = "gpt-5"\n\n[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "ctx7"]\n',
      'utf8'
    );

    // Setup Machine B existing private settings & local secret
    const agyMcpB = path.join(machineBHome, '.gemini', 'config', 'mcp_config.json');
    fs.mkdirSync(path.dirname(agyMcpB), { recursive: true });
    fs.writeFileSync(
      agyMcpB,
      JSON.stringify({
        mcpServers: {
          context7: {
            command: 'npx',
            args: ['-y', '@upstash/context7-mcp'],
            env: { CONTEXT7_API_KEY: 'local-secret-b' },
          },
        },
      }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(machineBHome, '.claude.json'),
      JSON.stringify({ oauthAccount: 'keep-machine-b-account', mcpServers: {} }),
      'utf8'
    );

    const codexTomlB = path.join(machineBHome, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(codexTomlB), { recursive: true });
    fs.writeFileSync(codexTomlB, 'model = "o3-machine-b"\n', 'utf8');
  });

  afterAll(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('pushes skills and masked MCP configs from Machine A and pulls cleanly to Machine B', async () => {
    const pathsA = getDefaultSyncPaths(machineAData, machineAHome);
    saveSyncConfig({ repoUrl: bareRemote, branch: 'main', secretMode: 'mask' }, pathsA);

    const pushRes = await pushSyncVault(pathsA);
    expect(pushRes.ok).toBe(true);
    expect(pushRes.skillsSynced).toBe(1);
    expect(pushRes.mcpFilesSynced).toBe(3);

    // Verify secret was masked inside vault
    const vaultedAgy = JSON.parse(fs.readFileSync(path.join(pathsA.vaultDir, 'mcp', 'agy.json'), 'utf8'));
    expect(vaultedAgy.mcpServers.context7.env.CONTEXT7_API_KEY).toBe('${CONTEXT7_API_KEY}');
    expect(vaultedAgy.mcpServers.context7.env.PUBLIC_FLAG).toBe('1');

    // Verify ~/.claude.json oauthAccount was NOT exported to vault
    const vaultedClaude = JSON.parse(fs.readFileSync(path.join(pathsA.vaultDir, 'mcp', 'claude-mcp.json'), 'utf8'));
    expect(vaultedClaude.oauthAccount).toBeUndefined();
    expect(vaultedClaude.mcpServers.demo.headers.Authorization).toBe('${Authorization}');

    // Pull on Machine B
    const pathsB = getDefaultSyncPaths(machineBData, machineBHome);
    saveSyncConfig({ repoUrl: bareRemote, branch: 'main', secretMode: 'mask' }, pathsB);

    const pullRes = await pullSyncVault(pathsB);
    expect(pullRes.ok).toBe(true);
    expect(pullRes.skillsSynced).toBe(1);

    // Skill copied to Machine B
    expect(fs.existsSync(path.join(machineBHome, '.agents', 'skills', 'demo-skill', 'SKILL.md'))).toBe(true);

    // Machine B's own secret preserved, backup created
    const agyB = JSON.parse(fs.readFileSync(path.join(machineBHome, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
    expect(agyB.mcpServers.context7.env.CONTEXT7_API_KEY).toBe('local-secret-b');
    expect(fs.existsSync(path.join(machineBHome, '.gemini', 'config', 'mcp_config.json.bak'))).toBe(true);

    // Machine B's ~/.claude.json preserved oauthAccount and merged mcpServers
    const claudeB = JSON.parse(fs.readFileSync(path.join(machineBHome, '.claude.json'), 'utf8'));
    expect(claudeB.oauthAccount).toBe('keep-machine-b-account');
    expect(claudeB.mcpServers.demo.url).toBe('https://example.com/mcp');

    // Machine B's Codex model preserved and [mcp_servers.context7] added
    const codexB = fs.readFileSync(path.join(machineBHome, '.codex', 'config.toml'), 'utf8');
    expect(codexB).toContain('model = "o3-machine-b"');
    expect(codexB).toContain('[mcp_servers.context7]');

    const stB = await getSyncStatus(pathsB);
    expect(stB.localSkillsCount).toBe(1);
    expect(stB.vaultInitialized).toBe(true);
  }, 15_000);
});
