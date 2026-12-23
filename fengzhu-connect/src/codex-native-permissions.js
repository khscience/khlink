const path = require('node:path');

// These read-only children are emitted by Codex itself for writable roots.
// Any other nested restriction needs its named profile; it cannot be
// represented faithfully with a legacy workspaceWrite sandbox.
const protectedChildren = new Set(['.git', '.agents', '.codex', '.aws']);

function workspaceSandbox(profile, cwd) {
  const scope = profile.file_system;
  if (scope?.type !== 'restricted' || scope.glob_scan_max_depth != null || !Array.isArray(scope.entries) ||
      !['enabled', 'restricted'].includes(profile.network) || !cwd) return null;
  const paths = path.win32.isAbsolute(cwd) && !cwd.startsWith('/') ? path.win32 : path.posix;
  const key = value => paths === path.win32 ? paths.normalize(value).toLowerCase() : paths.normalize(value);
  const writable = new Map();
  const guarded = [];
  const specials = new Set();
  for (const entry of scope.entries) {
    const p = entry?.path;
    if (p?.type === 'special') {
      const kind = p.value?.kind;
      if (!((kind === 'root' && entry.access === 'read') ||
            (['tmpdir', 'slash_tmp'].includes(kind) && entry.access === 'write'))) return null;
      if (entry.missing_path_behavior != null || Object.keys(p.value).length !== 1) return null;
      specials.add(kind);
    } else if (p?.type === 'path' && typeof p.path === 'string' && paths.isAbsolute(p.path)) {
      if (entry.access === 'write' && entry.missing_path_behavior == null) writable.set(key(p.path), p.path);
      else if (entry.access === 'read' && entry.missing_path_behavior === 'skip' && protectedChildren.has(paths.basename(p.path))) guarded.push(p.path);
      else return null;
    } else return null;
  }
  if (!specials.has('root') || !writable.has(key(cwd)) || guarded.some(p => key(paths.dirname(p)) !== key(cwd))) return null;
  writable.delete(key(cwd));
  return { type: 'workspaceWrite', writableRoots: [...writable.values()], networkAccess: profile.network === 'enabled',
    excludeTmpdirEnvVar: !specials.has('tmpdir'), excludeSlashTmp: !specials.has('slash_tmp') };
}

function nativeCodexPolicy(source, sandbox, readOnly, fullAccess, approvalPolicy) {
  if (source.nativeCodexPolicy) return source.nativeCodexPolicy;
  const named = source.activePermissionProfile || source.active_permission_profile;
  const profile = source.permission_profile || source.permissionProfile;
  const reviewer = source.approvalsReviewer || source.approvals_reviewer;
  const common = { approvalPolicy, ...(reviewer ? { approvalsReviewer: reviewer } : {}) };
  if (named?.id) return { ...common, profileId: named.id, readOnly };
  if (profile?.type === 'managed') {
    const scope = profile.file_system;
    if (scope?.type === 'restricted' && Array.isArray(scope.entries) &&
        scope.entries.every(e => e?.access === 'read') &&
        scope.entries.some(e => e.path?.type === 'special' && e.path.value?.kind === 'root' && Object.keys(e.path.value).length === 1)) {
      return { ...common, readOnly: true, networkAccess: profile.network === 'enabled' };
    }
    const workspace = workspaceSandbox(profile, source.cwd);
    return workspace ? { ...common, workspace } : { ...common, unsupported: true };
  }
  if (profile && profile.type !== 'disabled') return { ...common, unsupported: true };
  if (readOnly) {
    const access = sandbox?.access ?? sandbox?.read_only_access;
    if (access && access.type !== 'fullAccess' && access.type !== 'full-access') return { ...common, unsupported: true };
    return { ...common, readOnly, networkAccess: sandbox?.networkAccess === true || sandbox?.network_access === true };
  }
  if (sandbox?.type === 'workspaceWrite') return { ...common, workspace: sandbox };
  if (sandbox?.type === 'workspace-write') return { ...common, workspace: {
    type: 'workspaceWrite', writableRoots: sandbox.writable_roots || [], networkAccess: sandbox.network_access === true,
    excludeTmpdirEnvVar: sandbox.exclude_tmpdir_env_var === true, excludeSlashTmp: sandbox.exclude_slash_tmp === true,
  } };
  if (fullAccess) return { ...common, fullAccess: true };
  if (profile || (sandbox && !['workspace-write', 'workspaceWrite'].includes(sandbox))) return { ...common, unsupported: true };
  return !fullAccess && approvalPolicy === 'never' ? { ...common, readOnly: false } : null;
}

function nativePermissionParams(policy, resume = false) {
  if (!policy) return {};
  if (policy.unsupported) throw Object.assign(new Error('原会话使用自定义权限，当前 Codex 协议需要具名权限配置才能完整恢复。请在原会话选择具名配置，或在 khLink 明确选择新的权限。'), { delivery: 'not_sent' });
  const params = {};
  if (policy.approvalPolicy != null) params.approvalPolicy = policy.approvalPolicy;
  if (policy.approvalsReviewer) params.approvalsReviewer = policy.approvalsReviewer;
  if (policy.profileId) return { ...params, permissions: policy.profileId };
  if (policy.workspace) {
    const s = policy.workspace;
    if (!resume) return { ...params, sandboxPolicy: s };
    return { ...params, sandbox: 'workspace-write', config: { sandbox_workspace_write: {
      writable_roots: s.writableRoots || [], network_access: s.networkAccess === true,
      exclude_tmpdir_env_var: s.excludeTmpdirEnvVar === true, exclude_slash_tmp: s.excludeSlashTmp === true,
    } } };
  }
  if (policy.readOnly) return resume ? { ...params, sandbox: 'read-only' }
    : { ...params, sandboxPolicy: { type: 'readOnly', networkAccess: policy.networkAccess } };
  if (policy.fullAccess) return resume ? { ...params, sandbox: 'danger-full-access' }
    : { ...params, sandboxPolicy: { type: 'dangerFullAccess' } };
  return params;
}

module.exports = { nativeCodexPolicy, nativePermissionParams };
