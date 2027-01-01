import type { AccountView, FreeProjectView } from './account.js';
import type { Worker } from './agent-conversation.js';
import type { DictationState } from './dictation.js';
import type { IndexView, RecentProject } from './project-session-service.js';
import type { WorkView } from './project-work.js';

/** A saved objective for the selected project, with the result of its most recent check runs. */
export type SidebarObjective = {
  id: string;
  objective: string;
  updatedUtc: string;
  /** `passed` and `failed` describe the last recorded run of each check, not whether its inputs are still current. */
  status: 'failed' | 'open' | 'passed' | 'running';
  summary?: string;
  /** Where its message to a coding agent stands, when it has one. */
  progress?: string;
  /** The agent is working on it. */
  waiting?: boolean;
  /** The agent asked something and waits for the developer. */
  asks?: boolean
};

/** Everything the sidebar shows. Each value is a fact the host can state without waiting for a project read or the network. */
export type SidebarModel = {
  staging?: string;
  suggestion?: { id: string; text: string };
  tabMovesFocus?: boolean;
  brief?: boolean;
  trusted: boolean;
  projects: readonly {
    identity: string;
    name: string;
    root: string
  }[];
  recent: readonly RecentProject[];
  project?: {
    identity: string;
    name: string;
    root: string
  };
  index?: IndexView;
  /** Pending changes reported by VS Code Git; absent when Git is unavailable for the project. */
  changes?: number;
  currentId?: string;
  objectives: readonly SidebarObjective[];
  objectivesAvailable: boolean;
  /** Open tabs for a new objective that have no question yet. */
  blanks: readonly {
    tab: string;
    active: boolean;
    profile: string
  }[];
  /** Answers that the developer chose to keep, the newest first. */
  savedAnswers: readonly {
    id: string;
    session: string;
    question: string;
    profile: string;
    model: string;
    savedUtc: string
  }[];
  earlier: readonly {
    id: string;
    title: string;
    state: string
  }[];
  /** The coding agent for the next objective, and how many are on this computer. */
  engine?: {
    agentId?: string;
    agents: number;
    available: boolean;
    local: boolean;
    permission: string;
    profile: string;
    profileId: string;
    /** The objective that a message from the sidebar continues, or empty for a new one. */
    session: string;
    /** Who worked in this project, the latest first, with the figures that each one reported. A missing one is unknown. */
    used: readonly Worker[]
  };
  managed: {
    state: 'available' | 'unchecked' | 'unavailable';
    message?: string
  };
  account: AccountView;
  /** The Free project allowance for the selected project, once the account service has answered. */
  freeProject?: FreeProjectView;
  /** Whether new work may start in the selected project, and the next step when it may not. */
  work?: WorkView;
  /** New dependencies between modules and boundary crossings the engineering page holds. */
  engineeringAlerts?: number;
  /** Voice input for the composer. `here` is true while this sidebar, not the project page, holds the microphone. */
  voice?: {
    available: boolean;
    reason: string;
    installed: boolean;
    downloadMegabytes: number;
    state: DictationState;
    here: boolean
  };
  error?: string;
  /** How the last choice ended, when it worked. */
  notice?: string
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

/**
 * The sidebar page. It is written once; the model arrives by message and the page draws it, so an update never
 * reloads the page or loses focus. The page paints its last saved model before the host answers.
 */
export function sidebarShell(nonce: string, cspSource: string, assets: {
  script: string;
  style: string;
  iconScript: string;
  workScript: string;
  workStyle: string;
  /** The shared message box and what it builds on, in the order in which they load. */
  composerScripts: readonly string[];
  composerStyle: string;
  moesis: string;
  alphanso: string
}): string {
  return `<!DOCTYPE html>
  <html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src ${cspSource}; style-src ${cspSource}; script-src 'nonce-${nonce}'">
  <link rel="stylesheet" href="${escapeHtml(assets.style)}"><link rel="stylesheet" href="${escapeHtml(assets.workStyle)}"><link rel="stylesheet" href="${escapeHtml(assets.composerStyle)}"><title>Moesis</title></head>
  <body><div id="app" data-moesis="${escapeHtml(assets.moesis)}" data-alphanso="${escapeHtml(assets.alphanso)}">
  <div class="boot" aria-hidden="true"><span></span><span></span><span></span></div></div>
  <script defer nonce="${nonce}" src="${escapeHtml(assets.iconScript)}"></script>
  <script defer nonce="${nonce}" src="${escapeHtml(assets.workScript)}"></script>
  ${assets.composerScripts.map(script => `<script defer nonce="${nonce}" src="${escapeHtml(script)}"></script>`).join('\n  ')}
  <script defer nonce="${nonce}" src="${escapeHtml(assets.script)}"></script></body></html>`;
}
