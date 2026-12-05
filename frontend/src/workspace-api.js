let workspaceScope = 'local';

export function setWorkspaceScope(scope) {
  workspaceScope = scope;
}

export async function workspaceFetch(path, options = {}) {
  if (path === '/api/session' || path.startsWith('/api/session/')) return fetch(path, options);

  const scope = workspaceScope;
  const headers = new Headers(options.headers);
  if (scope) headers.set('X-Helios-Workspace', scope);
  const response = await fetch(path, {...options, headers});
  if (response.status === 401 || response.status === 409) {
    const error = await response.clone().json().catch(() => null);
    if (scope === workspaceScope && error?.code === 'workspace_session_changed') {
      window.dispatchEvent(new Event('helios-workspace-changed'));
    }
  }
  return response;
}
