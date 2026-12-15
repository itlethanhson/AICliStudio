import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type GitBranchItem,
  type GitDaySchedule,
  type GitHubPullRequestItem,
  type GitHubRepoItem,
  type GitWorkingTreeState,
  type GitScheduleMode,
  type GitScheduleStatusView,
  type GitWorkspaceInfo,
  type ManagedGitRepoItem,
} from '../api';
import { DocViewerModal } from './DocViewerModal';
import { FileTextIcon, FolderIcon, RefreshIcon, SearchIcon, TrashIcon, XIcon } from './Icons';

function highlightMatch(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const parts: ReactNode[] = [];
  let lastIdx = 0;
  let idx = lower.indexOf(qLower, lastIdx);
  while (idx !== -1) {
    if (idx > lastIdx) parts.push(text.slice(lastIdx, idx));
    parts.push(
      <mark key={idx} className="repo-match-highlight">
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    lastIdx = idx + q.length;
    idx = lower.indexOf(qLower, lastIdx);
  }
  if (lastIdx < text.length) parts.push(text.slice(lastIdx));
  return parts.length > 0 ? parts : text;
}

interface GitManagerModalProps {
  workspacePath: string;
  onSelectWorkspace: (path: string) => void;
  onAskAiAboutConflict?: (prompt: string) => void;
  onClose: () => void;
}

export function GitManagerModal({
  workspacePath,
  onSelectWorkspace,
  onAskAiAboutConflict,
  onClose,
}: GitManagerModalProps) {
  const [tab, setTab] = useState<'identity' | 'changes' | 'branches' | 'prs' | 'repos' | 'schedule'>('identity');
  const [workingTree, setWorkingTree] = useState<GitWorkingTreeState | null>(null);
  const [changesLoaded, setChangesLoaded] = useState(false);
  const [commitMsg, setCommitMsg] = useState('');
  const [prs, setPrs] = useState<GitHubPullRequestItem[]>([]);
  const [prsAvailable, setPrsAvailable] = useState(true);
  const [prsLoaded, setPrsLoaded] = useState(false);
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prBase, setPrBase] = useState('main');
  const [prDraft, setPrDraft] = useState(false);
  const [scheduleStatus, setScheduleStatus] = useState<GitScheduleStatusView | null>(null);
  const [schedEnabled, setSchedEnabled] = useState(false);
  const [schedMode, setSchedMode] = useState<GitScheduleMode>('confirm');
  const [schedCommitMsg, setSchedCommitMsg] = useState('chore: auto sync {date} {time}');
  const [schedDays, setSchedDays] = useState<Record<string, GitDaySchedule>>({});
  const [schedBusy, setSchedBusy] = useState(false);
  const [info, setInfo] = useState<GitWorkspaceInfo | null>(null);
  const [branches, setBranches] = useState<GitBranchItem[]>([]);
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  const [repos, setRepos] = useState<ManagedGitRepoItem[]>([]);
  const [ghRepos, setGhRepos] = useState<GitHubRepoItem[]>([]);
  const [ghAvailable, setGhAvailable] = useState(false);

  const [identityScope, setIdentityScope] = useState<'global' | 'local'>('global');
  const [gitName, setGitName] = useState('');
  const [gitEmail, setGitEmail] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [gitignoreTemplate, setGitignoreTemplate] = useState<'node' | 'php' | 'python' | 'none'>('node');

  const [newBranch, setNewBranch] = useState('');
  const [confirmDeleteBranch, setConfirmDeleteBranch] = useState<string | null>(null);

  const [cloneParentDir, setCloneParentDir] = useState(() => {
    const parts = workspacePath.replace(/[\\/]+$/, '').split(/[\\/]/);
    parts.pop();
    return parts.join('\\') || workspacePath;
  });
  const [cloneUrl, setCloneUrl] = useState('');
  const [cloneFolder, setCloneFolder] = useState('');

  const [newRepoName, setNewRepoName] = useState(() => workspacePath.split(/[\\/]/).filter(Boolean).pop() || '');
  const [newRepoVisibility, setNewRepoVisibility] = useState<'private' | 'public'>('private');
  const [newRepoDesc, setNewRepoDesc] = useState('');
  const [newRepoPushCurrent, setNewRepoPushCurrent] = useState(false);
  const [confirmDeleteGhRepo, setConfirmDeleteGhRepo] = useState<string | null>(null);
  const [repoQuery, setRepoQuery] = useState('');
  const [activeRepoIdx, setActiveRepoIdx] = useState(0);
  const [showDocs, setShowDocs] = useState(false);
  const [showGhHelp, setShowGhHelp] = useState(false);
  const repoQueryRef = useRef(repoQuery);
  repoQueryRef.current = repoQuery;

  const qNormalized = repoQuery.trim().toLowerCase();
  const filteredGhRepos = useMemo(() => {
    if (!qNormalized) return ghRepos;
    return ghRepos.filter(
      (gr) =>
        gr.nameWithOwner.toLowerCase().includes(qNormalized) ||
        gr.url.toLowerCase().includes(qNormalized),
    );
  }, [ghRepos, qNormalized]);

  const filteredLocalRepos = useMemo(() => {
    if (!qNormalized) return repos;
    return repos.filter(
      (r) =>
        r.name.toLowerCase().includes(qNormalized) ||
        r.path.toLowerCase().includes(qNormalized) ||
        (r.remoteOrigin || '').toLowerCase().includes(qNormalized),
    );
  }, [repos, qNormalized]);

  const flatRepoItems = useMemo(
    () => [
      ...filteredGhRepos.map((gr) => ({ kind: 'gh' as const, gh: gr })),
      ...filteredLocalRepos.map((r) => ({ kind: 'local' as const, local: r })),
    ],
    [filteredGhRepos, filteredLocalRepos],
  );

  useEffect(() => {
    setActiveRepoIdx(0);
  }, [repoQuery]);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const syncIdentityInputs = (data: GitWorkspaceInfo, scope: 'global' | 'local') => {
    const src = scope === 'local' ? data.localIdentity : data.globalIdentity;
    setGitName(src.name);
    setGitEmail(src.email);
  };

  const loadAll = async () => {
    setBusy(true);
    setErr(null);
    try {
      const [infoRes, branchRes, repoRes] = await Promise.all([
        api.getGitInfo(workspacePath),
        api.listGitBranches(workspacePath),
        api.listManagedGitRepos(),
      ]);
      setInfo(infoRes);
      syncIdentityInputs(infoRes, identityScope);
      setRemoteUrl(infoRes.remoteOrigin);
      setCurrentBranch(branchRes.current);
      setBranches(branchRes.branches);
      setRepos(repoRes.repos);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void loadAll();
    api
      .listGitHubRepos()
      .then((res) => {
        setGhAvailable(res.available);
        setGhRepos(res.repos);
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (repoQueryRef.current) {
          setRepoQuery('');
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [workspacePath]);

  const handleScopeChange = (nextScope: 'global' | 'local') => {
    setIdentityScope(nextScope);
    if (info) syncIdentityInputs(info, nextScope);
  };

  const handleSaveIdentity = async () => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.saveGitIdentity(workspacePath, identityScope, gitName, gitEmail);
      setInfo(res);
      setStatusMsg(`Đã lưu user.name & user.email (${identityScope}).`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRemote = async () => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.saveGitRemote(workspacePath, remoteUrl);
      setInfo(res);
      setStatusMsg('Đã cập nhật remote origin.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleTestRemote = async () => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.testGitRemote(workspacePath);
      if (res.ok) setStatusMsg(res.message);
      else setErr(res.message);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleInitRepo = async () => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      await api.initGitRepo(workspacePath, gitignoreTemplate);
      setStatusMsg('Đã khởi tạo Git repository' + (gitignoreTemplate !== 'none' ? ` + .gitignore (${gitignoreTemplate})` : '') + '.');
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBranch = async () => {
    if (!newBranch.trim()) return;
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.createGitBranch(workspacePath, newBranch.trim(), true);
      setNewBranch('');
      setStatusMsg(`Đã tạo & chuyển sang nhánh ${res.branch}.`);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchBranch = async (name: string) => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.switchGitBranch(workspacePath, name);
      setStatusMsg(`Đã chuyển sang nhánh ${res.branch}.`);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleMergeBranch = async (sourceBranch: string) => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.mergeGitBranch(workspacePath, sourceBranch);
      setStatusMsg(res.output);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handlePushBranch = async (name: string) => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.pushGitBranch(workspacePath, name);
      setStatusMsg(res.output);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBranch = async (name: string) => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      await api.deleteGitBranch(workspacePath, name, false);
      setConfirmDeleteBranch(null);
      setStatusMsg(`Đã xóa nhánh ${name}.`);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCloneRepo = async () => {
    if (!cloneParentDir.trim() || !cloneUrl.trim()) return;
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.cloneGitRepo(cloneParentDir.trim(), cloneUrl.trim(), cloneFolder.trim() || undefined);
      setCloneUrl('');
      setCloneFolder('');
      setStatusMsg(`Đã clone thành công về: ${res.clonedPath}`);
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateGitHubRepo = async () => {
    if (!newRepoName.trim()) return;
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.createGitHubRepo(workspacePath, {
        name: newRepoName.trim(),
        visibility: newRepoVisibility,
        description: newRepoDesc.trim() || undefined,
        pushCurrent: newRepoPushCurrent,
      });
      setNewRepoDesc('');
      setStatusMsg(res.url ? `Đã tạo Repository: ${res.url}` : res.output);
      await loadAll();
      api.listGitHubRepos().then((g) => {
        setGhAvailable(g.available);
        setGhRepos(g.repos);
      }).catch(() => {});
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteGitHubRepo = async (nameWithOwner: string) => {
    setBusy(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const res = await api.deleteGitHubRepo(nameWithOwner);
      setConfirmDeleteGhRepo(null);
      setStatusMsg(res.output);
      setGhRepos((prev) => prev.filter((r) => r.nameWithOwner !== nameWithOwner));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Git Manager">
      <div className="modal-card" style={{ maxWidth: 920, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <h3 className="modal-title">
            <FolderIcon size={15} />
            <span>Git Manager</span>
            {info && (
              <span className={`badge ${info.isGitRepo ? 'muted' : 'warn'}`} style={{ fontSize: 11 }}>
                {info.isGitRepo
                  ? `${info.currentBranch || 'HEAD'} · ${info.dirtyCount} thay đổi`
                  : 'Chưa có Git'}
              </span>
            )}
            {info?.ghUser && (
              <span className="statusbar-pill" style={{ fontSize: 11 }}>
                gh: {info.ghUser}
              </span>
            )}
          </h3>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-icon-mini"
              title="Đọc hướng dẫn cài đặt & phân quyền GitHub (docs/GITHUB_SETUP_GUIDE.md)"
              onClick={() => setShowDocs(true)}
            >
              <FileTextIcon size={12} />
              <span>Hướng dẫn</span>
            </button>
            <button type="button" className="btn btn-icon-mini" disabled={busy} onClick={() => void loadAll()}>
              <RefreshIcon size={12} />
              <span>Làm mới</span>
            </button>
            <button type="button" className="btn btn-icon-mini" onClick={onClose} aria-label="Đóng">
              <XIcon size={13} />
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn btn-icon-mini ${tab === 'identity' ? 'btn-primary' : ''}`}
            onClick={() => setTab('identity')}
          >
            Tài khoản & Remote
          </button>
          <button
            type="button"
            className={`btn btn-icon-mini ${tab === 'changes' ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab('changes');
              if (!changesLoaded && workspacePath) {
                setChangesLoaded(true);
                void api
                  .getGitWorkingTree(workspacePath)
                  .then((wt) => setWorkingTree(wt))
                  .catch(() => {});
              }
            }}
          >
            Commit &amp; Conflict {workingTree ? `(${workingTree.files.length})` : ''}
          </button>
          <button
            type="button"
            className={`btn btn-icon-mini ${tab === 'branches' ? 'btn-primary' : ''}`}
            onClick={() => setTab('branches')}
          >
            Nhánh ({branches.length})
          </button>
          <button
            type="button"
            className={`btn btn-icon-mini ${tab === 'prs' ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab('prs');
              if (!prsLoaded && workspacePath) {
                setPrsLoaded(true);
                void api
                  .listGitHubPrs(workspacePath)
                  .then((res) => {
                    setPrsAvailable(res.available);
                    setPrs(res.prs);
                  })
                  .catch(() => setPrsAvailable(false));
              }
            }}
          >
            Pull Requests {prsLoaded ? `(${prs.length})` : ''}
          </button>
          <button
            type="button"
            className={`btn btn-icon-mini ${tab === 'repos' ? 'btn-primary' : ''}`}
            onClick={() => setTab('repos')}
          >
            Dự án Git ({repos.length})
          </button>
          <button
            type="button"
            className={`btn btn-icon-mini ${tab === 'schedule' ? 'btn-primary' : ''}`}
            onClick={() => {
              setTab('schedule');
              if (!scheduleStatus && workspacePath) {
                void api.getGitSchedule(workspacePath).then((res) => {
                  setScheduleStatus(res);
                  setSchedEnabled(res.config.enabled);
                  setSchedMode(res.config.mode);
                  setSchedCommitMsg(res.config.commitMessage);
                  setSchedDays(res.config.days);
                }).catch(() => {});
              }
            }}
          >
            Lịch tự động {schedEnabled ? '●' : ''}
          </button>
        </div>

        {err && <div style={{ fontSize: 12, color: '#fca5a5' }}>Lỗi: {err}</div>}
        {statusMsg && <div style={{ fontSize: 12, color: '#34d399' }}>{statusMsg}</div>}

        {tab === 'identity' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {info && !info.isGitRepo && (
              <div className="git-mgr-box">
                <div style={{ fontSize: 12, fontWeight: 600 }}>Khởi tạo Git cho thư mục hiện tại</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{workspacePath}</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <select
                    className="input"
                    style={{ width: 200, height: 32, fontFamily: 'inherit', fontSize: 12 }}
                    value={gitignoreTemplate}
                    onChange={(e) => setGitignoreTemplate(e.target.value as 'node' | 'php' | 'python' | 'none')}
                  >
                    <option value="node">Tạo .gitignore Node/TS</option>
                    <option value="php">Tạo .gitignore PHP</option>
                    <option value="python">Tạo .gitignore Python</option>
                    <option value="none">Chỉ git init</option>
                  </select>
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleInitRepo()}>
                    Khởi tạo Git ngay
                  </button>
                </div>
              </div>
            )}

            <div className="git-mgr-box">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Cấu hình Tài khoản & Email Commit</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className={`btn btn-icon-mini ${identityScope === 'global' ? 'btn-primary' : ''}`}
                    onClick={() => handleScopeChange('global')}
                  >
                    Global (Toàn máy)
                  </button>
                  <button
                    type="button"
                    className={`btn btn-icon-mini ${identityScope === 'local' ? 'btn-primary' : ''}`}
                    disabled={!info?.isGitRepo}
                    onClick={() => handleScopeChange('local')}
                  >
                    Local (Riêng dự án này)
                  </button>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                  <span>user.name</span>
                  <input
                    className="input"
                    style={{ height: 32, fontSize: 12 }}
                    value={gitName}
                    onChange={(e) => setGitName(e.target.value)}
                    placeholder="Ví dụ: itlethanhson"
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                  <span>user.email</span>
                  <input
                    className="input"
                    style={{ height: 32, fontSize: 12 }}
                    value={gitEmail}
                    onChange={(e) => setGitEmail(e.target.value)}
                    placeholder="Ví dụ: email@domain.com"
                  />
                </label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSaveIdentity()}>
                  Lưu {identityScope === 'global' ? 'Global' : 'Local'}
                </button>
              </div>
            </div>

            <div className="git-mgr-box">
              <div style={{ fontSize: 12, fontWeight: 600 }}>Remote Repository (origin)</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ height: 32, flex: 1, minWidth: 240, fontSize: 12 }}
                  value={remoteUrl}
                  onChange={(e) => setRemoteUrl(e.target.value)}
                  placeholder="https://github.com/username/repo.git"
                  disabled={!info?.isGitRepo}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !info?.isGitRepo || !remoteUrl.trim()}
                  onClick={() => void handleSaveRemote()}
                >
                  Lưu Remote
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !info?.isGitRepo}
                  onClick={() => void handleTestRemote()}
                >
                  Test kết nối
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'changes' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {(workingTree?.inMerge || workingTree?.inRebase || (workingTree?.files.some((f) => f.conflict) ?? false)) && (
              <div className="git-mgr-box" style={{ borderColor: 'rgba(248, 113, 113, 0.45)', background: 'rgba(248, 113, 113, 0.08)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#fca5a5' }}>
                    Đang trong phiên {workingTree?.inRebase ? 'Rebase' : 'Merge'} —{' '}
                    {workingTree?.files.filter((f) => f.conflict).length ?? 0} file xung đột
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-icon-mini"
                      disabled={busy || (workingTree?.files.some((f) => f.conflict) ?? false)}
                      onClick={async () => {
                        setBusy(true);
                        setErr(null);
                        try {
                          const res = await api.runConflictAction(workspacePath, 'continue');
                          setStatusMsg(res.output);
                          setWorkingTree(await api.getGitWorkingTree(workspacePath));
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : String(e));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Tiếp tục {workingTree?.inRebase ? 'Rebase' : 'Merge'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      style={{ color: '#fca5a5' }}
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setErr(null);
                        try {
                          const res = await api.runConflictAction(workspacePath, 'abort');
                          setStatusMsg(res.output);
                          setWorkingTree(await api.getGitWorkingTree(workspacePath));
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : String(e));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Hủy bỏ (Abort)
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="git-mgr-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>
                  File thay đổi ({workingTree?.files.length ?? 0})
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        setWorkingTree(await api.stageGitFiles(workspacePath, [], true));
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Stage tất cả
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        setWorkingTree(await api.stageGitFiles(workspacePath, [], false));
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Bỏ stage
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        setWorkingTree(await api.getGitWorkingTree(workspacePath));
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <RefreshIcon size={11} />
                    <span>Làm mới</span>
                  </button>
                </div>
              </div>

              {!workingTree || workingTree.files.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>
                  Working tree sạch, không có file thay đổi.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6, maxHeight: 210, overflowY: 'auto' }}>
                  {workingTree.files.map((f) => (
                    <div key={f.path} className="git-branch-row" style={{ alignItems: 'center' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 7, flex: 1, minWidth: 0, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={f.staged}
                          disabled={busy}
                          onChange={async (e) => {
                            setBusy(true);
                            setErr(null);
                            try {
                              setWorkingTree(await api.stageGitFiles(workspacePath, [f.path], e.target.checked));
                            } catch (err) {
                              setErr(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        />
                        <span
                          className={`statusbar-pill ${f.conflict ? 'warn' : ''}`}
                          style={{ fontFamily: 'var(--font-mono)', fontSize: 10, minWidth: 28, textAlign: 'center' }}
                        >
                          {f.code}
                        </span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {f.path}
                        </span>
                      </label>
                      {f.conflict && onAskAiAboutConflict && (
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const snip = await api.readConflictSnippet(workspacePath, f.path);
                              onAskAiAboutConflict(
                                `Hãy kiểm tra và giải quyết conflict Git trong file \`${snip.path}\` giúp tôi (giữ logic đúng của cả hai bên rồi xóa markers <<<<<<< ======= >>>>>>>):\n\n\`\`\`\n${snip.snippet}\n\`\`\``
                              );
                            } catch (e) {
                              setErr(e instanceof Error ? e.message : String(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Gửi AI sửa
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="git-mgr-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Tạo Commit</span>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErr(null);
                    try {
                      const s = await api.suggestCommitMessage(workspacePath);
                      setCommitMsg(s.message);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Gợi ý Message
                </button>
              </div>
              <input
                className="input"
                style={{ marginTop: 6, width: '100%' }}
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                placeholder="feat: mô tả ngắn gọn thay đổi..."
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  disabled={busy || !commitMsg.trim()}
                  onClick={async () => {
                    setBusy(true);
                    setErr(null);
                    setStatusMsg(null);
                    try {
                      const staged = workingTree?.files.filter((f) => f.staged).map((f) => f.path) ?? [];
                      const res = await api.commitGitChanges(workspacePath, commitMsg, staged.length === 0 ? workingTree?.files.map((f) => f.path) : undefined, false);
                      setStatusMsg(res.output);
                      setCommitMsg('');
                      setWorkingTree(await api.getGitWorkingTree(workspacePath));
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Commit
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-icon-mini"
                  disabled={busy || !commitMsg.trim()}
                  onClick={async () => {
                    setBusy(true);
                    setErr(null);
                    setStatusMsg(null);
                    try {
                      const staged = workingTree?.files.filter((f) => f.staged).map((f) => f.path) ?? [];
                      const res = await api.commitGitChanges(workspacePath, commitMsg, staged.length === 0 ? workingTree?.files.map((f) => f.path) : undefined, true);
                      setStatusMsg(res.output);
                      setCommitMsg('');
                      setWorkingTree(await api.getGitWorkingTree(workspacePath));
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Commit &amp; Push
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'branches' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input"
                style={{ height: 32, flex: 1, fontSize: 12 }}
                value={newBranch}
                onChange={(e) => setNewBranch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreateBranch();
                  }
                }}
                placeholder="Tên nhánh mới (ví dụ: feat/login-ui)..."
                disabled={!info?.isGitRepo}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !info?.isGitRepo || !newBranch.trim()}
                onClick={() => void handleCreateBranch()}
              >
                + Tạo & Chuyển nhánh
              </button>
            </div>

            <div className="dir-list" style={{ maxHeight: 300 }}>
              {branches.length === 0 ? (
                <div className="empty-state" style={{ fontSize: 12 }}>
                  {info?.isGitRepo ? 'Chưa có nhánh (hãy commit lần đầu để tạo main).' : 'Thư mục chưa khởi tạo Git.'}
                </div>
              ) : (
                branches.map((b) => (
                  <div key={b.name} className="dir-item" style={{ justifyContent: 'space-between', cursor: 'default', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                      <span
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: 12,
                          fontWeight: b.isCurrent ? 700 : 400,
                          color: b.isCurrent ? '#34d399' : b.isRemote ? '#93c5fd' : 'var(--text-main)',
                        }}
                      >
                        {b.isCurrent ? `* ${b.name}` : b.name}
                      </span>
                      {b.upstream && (
                        <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                          → {b.upstream} {b.track}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      {!b.isCurrent && (
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          disabled={busy}
                          onClick={() => void handleSwitchBranch(b.name)}
                        >
                          Chuyển
                        </button>
                      )}
                      {!b.isRemote && !b.isCurrent && currentBranch && (
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          disabled={busy}
                          onClick={() => void handleMergeBranch(b.name)}
                        >
                          Merge vào {currentBranch}
                        </button>
                      )}
                      {!b.isRemote && (
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          disabled={busy}
                          onClick={() => void handlePushBranch(b.name)}
                        >
                          Push
                        </button>
                      )}
                      {!b.isRemote && !b.isCurrent && (
                        confirmDeleteBranch !== b.name ? (
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            style={{ color: '#fca5a5' }}
                            disabled={busy}
                            onClick={() => setConfirmDeleteBranch(b.name)}
                            aria-label={`Xóa nhánh ${b.name}`}
                          >
                            <TrashIcon size={11} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            style={{ background: 'var(--danger-soft)', color: '#fca5a5' }}
                            disabled={busy}
                            onClick={() => void handleDeleteBranch(b.name)}
                          >
                            Xác nhận xóa
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'prs' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="git-mgr-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>
                  Tạo Pull Request từ nhánh hiện tại ({currentBranch || 'HEAD'})
                </span>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErr(null);
                    try {
                      const s = await api.summarizePrBranch(workspacePath, prBase || 'main');
                      setPrTitle(s.title);
                      setPrBody(s.body);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Tự điền từ Commits
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={prTitle}
                  onChange={(e) => setPrTitle(e.target.value)}
                  placeholder="Tiêu đề Pull Request..."
                />
                <input
                  className="input"
                  style={{ width: 110 }}
                  value={prBase}
                  onChange={(e) => setPrBase(e.target.value)}
                  placeholder="Base (main)"
                />
              </div>
              <textarea
                className="input"
                rows={3}
                style={{ marginTop: 6, resize: 'vertical', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
                value={prBody}
                onChange={(e) => setPrBody(e.target.value)}
                placeholder="Mô tả thay đổi (tùy chọn)..."
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)' }}>
                  <input type="checkbox" checked={prDraft} onChange={(e) => setPrDraft(e.target.checked)} />
                  <span>Tạo dạng Draft PR</span>
                </label>
                <button
                  type="button"
                  className="btn btn-primary btn-icon-mini"
                  disabled={busy || !prTitle.trim()}
                  onClick={async () => {
                    setBusy(true);
                    setErr(null);
                    setStatusMsg(null);
                    try {
                      const res = await api.createGitHubPr(workspacePath, {
                        title: prTitle,
                        body: prBody,
                        base: prBase || 'main',
                        draft: prDraft,
                      });
                      setStatusMsg(res.url ? `Đã tạo PR: ${res.url}` : res.output);
                      setPrTitle('');
                      setPrBody('');
                      const listRes = await api.listGitHubPrs(workspacePath);
                      setPrsAvailable(listRes.available);
                      setPrs(listRes.prs);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Tạo Pull Request
                </button>
              </div>
            </div>

            <div className="git-mgr-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Pull Requests đang mở ({prs.length})</span>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErr(null);
                    try {
                      const res = await api.listGitHubPrs(workspacePath);
                      setPrsAvailable(res.available);
                      setPrs(res.prs);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <RefreshIcon size={11} />
                  <span>Làm mới</span>
                </button>
              </div>
              {!prsAvailable ? (
                <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>
                  Chưa kết nối GitHub CLI (`gh auth login`) hoặc repo chưa gắn remote GitHub.
                </div>
              ) : prs.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>
                  Không có Pull Request nào đang mở.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6, maxHeight: 230, overflowY: 'auto' }}>
                  {prs.map((pr) => (
                    <div key={pr.number} className="git-branch-row" style={{ alignItems: 'center' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ color: '#34d399', fontFamily: 'var(--font-mono)' }}>#{pr.number}</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pr.title}</span>
                          {pr.isDraft && <span className="statusbar-pill">DRAFT</span>}
                          {pr.mergeable === 'CONFLICTING' && <span className="statusbar-pill warn">CONFLICT</span>}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {pr.headRefName} → {pr.baseRefName}
                          {pr.author?.login ? ` · @${pr.author.login}` : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setErr(null);
                            try {
                              const res = await api.checkoutGitHubPr(workspacePath, pr.number);
                              setStatusMsg(res.output);
                              await loadAll();
                            } catch (e) {
                              setErr(e instanceof Error ? e.message : String(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Checkout
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-icon-mini"
                          disabled={busy || pr.mergeable === 'CONFLICTING'}
                          onClick={async () => {
                            setBusy(true);
                            setErr(null);
                            try {
                              const res = await api.mergeGitHubPr(workspacePath, pr.number, 'squash');
                              setStatusMsg(res.output);
                              const listRes = await api.listGitHubPrs(workspacePath);
                              setPrs(listRes.prs);
                              await loadAll();
                            } catch (e) {
                              setErr(e instanceof Error ? e.message : String(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Merge
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon-mini"
                          onClick={() => window.open(pr.url, '_blank', 'noopener,noreferrer')}
                        >
                          Mở
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'repos' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="git-mgr-box">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Tạo Repository mới trên GitHub (`gh repo create`)</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {!info?.ghUser && (
                    <span style={{ fontSize: 11, color: '#fbbf24' }}>
                      Cần cài & đăng nhập GitHub CLI (`gh auth login`)
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn btn-icon-mini"
                    onClick={() => setShowGhHelp((v) => !v)}
                    title="Xem hướng dẫn kết nối & phân quyền GitHub CLI"
                  >
                    {showGhHelp ? 'Ẩn hướng dẫn' : 'Hướng dẫn & Phân quyền'}
                  </button>
                </div>
              </div>
              {showGhHelp && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    background: 'rgba(16, 185, 129, 0.08)',
                    border: '1px solid rgba(16, 185, 129, 0.28)',
                    fontSize: 11.5,
                    color: 'var(--text-muted)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div>
                    <strong style={{ color: 'var(--text)' }}>Phân quyền cần thiết:</strong>{' '}
                    <code>repo</code> (tạo/clone/push), <code>read:org</code> (repo nhóm),{' '}
                    <code>delete_repo</code> (bắt buộc để xóa repo).
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: '#34d399' }}>
                      gh auth refresh -h github.com -s repo,read:org,delete_repo
                    </code>
                    <button
                      type="button"
                      className="btn btn-icon-mini"
                      onClick={() => {
                        void navigator.clipboard?.writeText('gh auth refresh -h github.com -s repo,read:org,delete_repo');
                        setStatusMsg('Đã sao chép lệnh cấp quyền GitHub CLI vào clipboard.');
                      }}
                    >
                      Copy lệnh
                    </button>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                    Xem chi tiết tại <code>docs/GITHUB_SETUP_GUIDE.md</code> (bao gồm xử lý lỗi <code>HTTP_404</code> / <code>MISSING_DELETE_REPO_SCOPE</code>).
                  </div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px 1fr', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={newRepoName}
                  onChange={(e) => setNewRepoName(e.target.value)}
                  placeholder="Tên Repository (vd: my-project)"
                />
                <select
                  className="input"
                  style={{ height: 32, fontSize: 12, fontFamily: 'inherit' }}
                  value={newRepoVisibility}
                  onChange={(e) => setNewRepoVisibility(e.target.value as 'private' | 'public')}
                >
                  <option value="private">Private</option>
                  <option value="public">Public</option>
                </select>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12, fontFamily: 'inherit' }}
                  value={newRepoDesc}
                  onChange={(e) => setNewRepoDesc(e.target.value)}
                  placeholder="Mô tả ngắn (tùy chọn)"
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-muted)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={newRepoPushCurrent}
                    onChange={(e) => setNewRepoPushCurrent(e.target.checked)}
                  />
                  <span>
                    Gắn `origin` & Push thư mục hiện tại lên luôn
                    {info?.remoteOrigin ? (
                      <span style={{ color: '#fbbf24' }}> (sẽ đổi origin sang repo mới)</span>
                    ) : null}
                  </span>
                </label>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !info?.ghUser || !newRepoName.trim()}
                  onClick={() => void handleCreateGitHubRepo()}
                >
                  + Tạo Repo trên GitHub
                </button>
              </div>
            </div>

            <div className="git-mgr-box">
              <div style={{ fontSize: 12, fontWeight: 600 }}>Clone Repository mới từ URL</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px', gap: 8 }}>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={cloneParentDir}
                  onChange={(e) => setCloneParentDir(e.target.value)}
                  placeholder="Thư mục cha (vd: D:\RBWStack\www\tool)"
                />
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={cloneUrl}
                  onChange={(e) => setCloneUrl(e.target.value)}
                  placeholder="https://github.com/user/repo.git"
                />
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12 }}
                  value={cloneFolder}
                  onChange={(e) => setCloneFolder(e.target.value)}
                  placeholder="Tên thư mục (tùy chọn)"
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !cloneParentDir.trim() || !cloneUrl.trim()}
                  onClick={() => void handleCloneRepo()}
                >
                  Clone Repo
                </button>
              </div>
            </div>

            <div className="git-mgr-box" style={{ gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Tìm nhanh Repository (Autocomplete)</span>
                <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                  ↑/↓ chọn · Enter mở/điền URL · Esc xóa
                </span>
              </div>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <span style={{ position: 'absolute', left: 10, display: 'inline-flex', color: 'var(--text-dim)', pointerEvents: 'none' }}>
                  <SearchIcon size={13} />
                </span>
                <input
                  className="input"
                  style={{ height: 32, fontSize: 12, paddingLeft: 30, paddingRight: repoQuery ? 28 : 10, width: '100%' }}
                  value={repoQuery}
                  onChange={(e) => setRepoQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      if (flatRepoItems.length > 0) {
                        setActiveRepoIdx((i) => Math.min(i + 1, flatRepoItems.length - 1));
                      }
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      if (flatRepoItems.length > 0) {
                        setActiveRepoIdx((i) => Math.max(i - 1, 0));
                      }
                    } else if (e.key === 'Enter') {
                      const item = flatRepoItems[activeRepoIdx];
                      if (!item) return;
                      e.preventDefault();
                      if (item.kind === 'gh') {
                        setCloneUrl(`${item.gh.url}.git`);
                        setStatusMsg(`Đã điền URL clone: ${item.gh.nameWithOwner}`);
                      } else if (item.local.exists) {
                        onSelectWorkspace(item.local.path);
                        onClose();
                      }
                    } else if (e.key === 'Escape' && repoQuery) {
                      e.preventDefault();
                      e.stopPropagation();
                      setRepoQuery('');
                    }
                  }}
                  placeholder="Gõ tên repo GitHub hoặc workspace local để lọc & active..."
                />
                {repoQuery && (
                  <button
                    type="button"
                    className="btn-icon"
                    style={{ position: 'absolute', right: 4, width: 22, height: 22 }}
                    onClick={() => setRepoQuery('')}
                    title="Xóa từ khóa"
                    aria-label="Xóa từ khóa tìm repo"
                  >
                    <XIcon size={11} />
                  </button>
                )}
              </div>
            </div>

            {ghAvailable && ghRepos.length > 0 && (
              <div>
                <div className="snippet-section-title">
                  GitHub Repos từ tài khoản của bạn (`gh repo list`) — {filteredGhRepos.length}/{ghRepos.length}
                </div>
                <div className="dir-list" style={{ maxHeight: 150 }}>
                  {filteredGhRepos.length === 0 ? (
                    <div style={{ padding: '8px 10px', fontSize: 11.5, color: 'var(--text-dim)' }}>
                      Không có GitHub repo nào khớp "{repoQuery.trim()}"
                    </div>
                  ) : (
                    filteredGhRepos.map((gr, idx) => (
                      <div
                        key={gr.url}
                        className={`dir-item${idx === activeRepoIdx ? ' is-repo-active' : ''}`}
                        style={{ justifyContent: 'space-between', cursor: 'default', gap: 8 }}
                        onMouseEnter={() => setActiveRepoIdx(idx)}
                      >
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                          {highlightMatch(gr.nameWithOwner, repoQuery)}{' '}
                          <span style={{ color: 'var(--text-dim)' }}>{gr.isPrivate ? '(private)' : '(public)'}</span>
                        </span>
                        <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            disabled={busy}
                            onClick={() => setCloneUrl(`${gr.url}.git`)}
                          >
                            Điền URL Clone
                          </button>
                          {confirmDeleteGhRepo !== gr.nameWithOwner ? (
                            <button
                              type="button"
                              className="btn btn-icon-mini"
                              style={{ color: '#fca5a5' }}
                              disabled={busy}
                              onClick={() => setConfirmDeleteGhRepo(gr.nameWithOwner)}
                              title={`Xóa repository ${gr.nameWithOwner} trên GitHub`}
                              aria-label={`Xóa ${gr.nameWithOwner}`}
                            >
                              <TrashIcon size={11} />
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn btn-icon-mini"
                                style={{ background: 'var(--danger-soft)', color: '#fca5a5', borderColor: 'rgba(239,68,68,0.45)' }}
                                disabled={busy}
                                onClick={() => void handleDeleteGitHubRepo(gr.nameWithOwner)}
                              >
                                Xác nhận xóa
                              </button>
                              <button
                                type="button"
                                className="btn btn-icon-mini"
                                disabled={busy}
                                onClick={() => setConfirmDeleteGhRepo(null)}
                              >
                                Hủy
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            <div>
              <div className="snippet-section-title">
                Các dự án (Workspace) đã quản lý — {filteredLocalRepos.length}/{repos.length}
              </div>
              <div className="dir-list" style={{ maxHeight: 200 }}>
                {filteredLocalRepos.length === 0 ? (
                  <div style={{ padding: '8px 10px', fontSize: 11.5, color: 'var(--text-dim)' }}>
                    Không có workspace nào khớp "{repoQuery.trim()}"
                  </div>
                ) : (
                  filteredLocalRepos.map((r, idx) => {
                    const flatIdx = filteredGhRepos.length + idx;
                    return (
                      <div
                        key={r.path}
                        className={`dir-item${flatIdx === activeRepoIdx ? ' is-repo-active' : ''}`}
                        style={{ justifyContent: 'space-between', cursor: 'default', gap: 8 }}
                        onMouseEnter={() => setActiveRepoIdx(flatIdx)}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <strong style={{ fontSize: 12 }}>{highlightMatch(r.name, repoQuery)}</strong>
                            {r.isGitRepo ? (
                              <span className="statusbar-pill" style={{ fontSize: 10.5 }}>
                                {r.branch || 'HEAD'} · {r.dirtyCount} sửa
                              </span>
                            ) : (
                              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>Chưa có Git</span>
                            )}
                          </div>
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {highlightMatch(r.path, repoQuery)}
                            {r.remoteOrigin ? ' · ' : ''}
                            {r.remoteOrigin ? highlightMatch(r.remoteOrigin, repoQuery) : null}
                          </span>
                        </div>
                        {r.exists && (
                          <button
                            type="button"
                            className="btn btn-icon-mini"
                            onClick={() => {
                              onSelectWorkspace(r.path);
                              onClose();
                            }}
                          >
                            Mở dự án
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'schedule' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="summary-cell" style={{ padding: '10px 12px', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={schedEnabled}
                    onChange={(e) => setSchedEnabled(e.target.checked)}
                  />
                  <span>Bật lịch Git tự động (Pull đầu giờ &amp; Push cuối buổi)</span>
                </label>
                <span className={`badge ${scheduleStatus?.gitConnected ? 'ok' : ''}`} style={{ fontSize: 11 }}>
                  {scheduleStatus?.gitConnected
                    ? `Đã kết nối (${scheduleStatus.branch || 'main'})`
                    : 'Chưa kết nối remote origin'}
                </span>
              </div>
              {!scheduleStatus?.gitConnected && (
                <div style={{ fontSize: 11.5, color: '#fca5a5' }}>
                  Workspace hiện tại chưa có Git hoặc chưa gắn remote <code>origin</code>. Lịch chỉ kích hoạt khi đã kết nối Git.
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 8, marginTop: 2 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Chế độ thực thi</span>
                  <select
                    className="input"
                    style={{ height: 30, fontSize: 12 }}
                    value={schedMode}
                    onChange={(e) => setSchedMode(e.target.value as GitScheduleMode)}
                  >
                    <option value="confirm">Hỏi xác nhận trước khi chạy (Khuyên dùng)</option>
                    <option value="auto">Tự động chạy ngầm không hỏi</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Mẫu Commit Message (khi Push)</span>
                  <input
                    className="input"
                    style={{ height: 30, fontSize: 12, fontFamily: 'var(--font-mono)' }}
                    value={schedCommitMsg}
                    onChange={(e) => setSchedCommitMsg(e.target.value)}
                    placeholder="chore: auto sync {date} {time}"
                  />
                </label>
              </div>
            </div>

            <div className="summary-cell" style={{ padding: '10px 12px', gap: 6 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 2 }}>
                Lịch theo ngày trong tuần (T2–T6: Pull 08:15 · Push 16:30 | T7: Push 11:30)
              </div>
              {[
                { key: '1', label: 'Thứ 2' },
                { key: '2', label: 'Thứ 3' },
                { key: '3', label: 'Thứ 4' },
                { key: '4', label: 'Thứ 5' },
                { key: '5', label: 'Thứ 6' },
                { key: '6', label: 'Thứ 7' },
                { key: '0', label: 'Chủ Nhật' },
              ].map(({ key, label }) => {
                const day = schedDays[key] || {
                  enabled: false,
                  pullEnabled: false,
                  pullTime: '08:15',
                  pushEnabled: false,
                  pushTime: key === '6' ? '11:30' : '16:30',
                };
                const patchDay = (p: Partial<GitDaySchedule>) =>
                  setSchedDays((prev) => ({ ...prev, [key]: { ...day, ...p } }));
                return (
                  <div
                    key={key}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '95px 1fr 1fr',
                      alignItems: 'center',
                      gap: 8,
                      padding: '4px 6px',
                      borderRadius: 6,
                      background: 'var(--bg-canvas)',
                      fontSize: 11.5,
                    }}
                  >
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={day.enabled}
                        onChange={(e) => patchDay({ enabled: e.target.checked })}
                      />
                      <span>{label}</span>
                    </label>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, opacity: day.enabled ? 1 : 0.45 }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          disabled={!day.enabled}
                          checked={day.pullEnabled}
                          onChange={(e) => patchDay({ pullEnabled: e.target.checked })}
                        />
                        <span>Pull</span>
                      </label>
                      <input
                        type="time"
                        className="input"
                        style={{ height: 24, padding: '0 5px', fontSize: 11, width: 92 }}
                        disabled={!day.enabled || !day.pullEnabled}
                        value={day.pullTime}
                        onChange={(e) => patchDay({ pullTime: e.target.value })}
                      />
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, opacity: day.enabled ? 1 : 0.45 }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          disabled={!day.enabled}
                          checked={day.pushEnabled}
                          onChange={(e) => patchDay({ pushEnabled: e.target.checked })}
                        />
                        <span>Push</span>
                      </label>
                      <input
                        type="time"
                        className="input"
                        style={{ height: 24, padding: '0 5px', fontSize: 11, width: 92 }}
                        disabled={!day.enabled || !day.pushEnabled}
                        value={day.pushTime}
                        onChange={(e) => patchDay({ pushTime: e.target.value })}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'inline-flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  disabled={schedBusy || !scheduleStatus?.gitConnected}
                  onClick={async () => {
                    setSchedBusy(true);
                    setErr(null);
                    setStatusMsg(null);
                    try {
                      const res = await api.runGitSchedule({ workspace: workspacePath, kind: 'pull' });
                      setScheduleStatus((prev) => (prev ? { ...prev, config: res.config } : prev));
                      if (res.ok) setStatusMsg(`Pull xong: ${res.message}`);
                      else setErr(res.message);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setSchedBusy(false);
                    }
                  }}
                >
                  Chạy thử Pull
                </button>
                <button
                  type="button"
                  className="btn btn-icon-mini"
                  disabled={schedBusy || !scheduleStatus?.gitConnected}
                  onClick={async () => {
                    setSchedBusy(true);
                    setErr(null);
                    setStatusMsg(null);
                    try {
                      const res = await api.runGitSchedule({
                        workspace: workspacePath,
                        kind: 'push',
                        commitMessage: schedCommitMsg,
                      });
                      setScheduleStatus((prev) => (prev ? { ...prev, config: res.config } : prev));
                      if (res.ok) setStatusMsg(`Push xong: ${res.message}`);
                      else setErr(res.message);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : String(e));
                    } finally {
                      setSchedBusy(false);
                    }
                  }}
                >
                  Chạy thử Push
                </button>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={schedBusy}
                onClick={async () => {
                  setSchedBusy(true);
                  setErr(null);
                  setStatusMsg(null);
                  try {
                    const res = await api.saveGitSchedule({
                      workspace: workspacePath,
                      enabled: schedEnabled,
                      mode: schedMode,
                      commitMessage: schedCommitMsg,
                      days: schedDays,
                    });
                    setScheduleStatus(res);
                    setStatusMsg('Đã lưu cài đặt lịch Git tự động.');
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setSchedBusy(false);
                  }
                }}
              >
                {schedBusy ? 'Đang lưu...' : 'Lưu lịch tự động'}
              </button>
            </div>

            {scheduleStatus?.config.history && scheduleStatus.config.history.length > 0 && (
              <div className="summary-cell" style={{ padding: '8px 10px', gap: 4, maxHeight: 130, overflowY: 'auto' }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>Nhật ký chạy gần đây</span>
                {scheduleStatus.config.history.slice(0, 8).map((h) => (
                  <div key={h.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
                    <span style={{ color: h.ok ? '#34d399' : '#fca5a5', fontWeight: 600 }}>
                      {h.kind.toUpperCase()} {h.ok ? 'OK' : 'ERR'} · {new Date(h.at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <span style={{ color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {h.message}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {showDocs && (
        <DocViewerModal
          docName="GITHUB_SETUP_GUIDE.md"
          title="Hướng dẫn kết nối GitHub & Phân quyền"
          onClose={() => setShowDocs(false)}
        />
      )}
    </div>
  );
}
