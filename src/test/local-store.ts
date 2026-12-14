// In-memory test mock store. File-based dev_store.json has been removed in favor of real PostgreSQL.

interface StoreSchema {
  users: any[];
  workspaces: any[];
  workspace_legal_acknowledgements: any[];
  sessions: any[];
  api_keys: any[];
  social_accounts: any[];
  google_connections: any[];
  social_campaigns: any[];
  post_runs: any[];
  email_accounts: any[];
  account_limit_history: any[];
  admin_actions: any[];
  outreach_campaigns: any[];
  outreach_campaign_accounts: any[];
  outreach_templates: any[];
  campaign_recipients: any[];
  email_messages: any[];
  scheduled_replies: any[];
  followup_sequences: any[];
  campaign_steps: any[];
  campaign_variants: any[];
  tracking_events: any[];
  tracking_domains: any[];
  warmup_logs: any[];
  suppressions: any[];
  lead_searches: any[];
  leads: any[];
  lead_lists: any[];
  lead_list_members: any[];
  admin_audit_logs: any[];
  activity_logs: any[];
  plans: any[];
  user_limit_overrides: any[];
  usage_counters: any[];
  subscriptions: any[];
  payments: any[];
  notifications: any[];
  processed_webhook_events: any[];
  error_logs: any[];
  system_settings: any[];
  verification_tokens: any[];
  apify_usage_logs: any[];
  apify_keys: any[];
}

function getInitialStore(): StoreSchema {
  return {
    users: [],
    workspaces: [],
    workspace_legal_acknowledgements: [],
    sessions: [],
    verification_tokens: [],
    api_keys: [],
    social_accounts: [],
    google_connections: [],
    social_campaigns: [],
    post_runs: [],
    email_accounts: [],
    account_limit_history: [],
    admin_actions: [],
    outreach_campaigns: [],
    outreach_campaign_accounts: [],
    outreach_templates: [],
    campaign_recipients: [],
    email_messages: [],
    scheduled_replies: [],
    followup_sequences: [],
    campaign_steps: [],
    campaign_variants: [],
    tracking_events: [],
    tracking_domains: [],
    warmup_logs: [],
    suppressions: [],
    lead_searches: [],
    leads: [],
    lead_lists: [],
    lead_list_members: [],
    admin_audit_logs: [],
    activity_logs: [],
    plans: [],
    user_limit_overrides: [],
    usage_counters: [],
    subscriptions: [],
    payments: [],
    notifications: [],
    processed_webhook_events: [],
    error_logs: [],
    system_settings: [],
    apify_usage_logs: [],
    apify_keys: [],
  };
}

let inMemoryStore: StoreSchema | null = null;

function loadStore(): StoreSchema {
  if (!inMemoryStore) {
    inMemoryStore = getInitialStore();
  }
  return inMemoryStore;
}

function saveStore(_storeToSave?: StoreSchema): void {
  // Pure in-memory mock for test isolation - zero disk persistence
}

export const localDevStore = {
  // --- Users ---
  getUsers: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.users) store.users = [];
    return filter ? store.users.filter(filter) : store.users;
  },
  findUser: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.users) store.users = [];
    return store.users.find(filter) || null;
  },
  saveUser: (item: any) => {
    const store = loadStore();
    if (!store.users) store.users = [];
    const idx = store.users.findIndex((u) => u.id === item.id || (u.email && u.email.toLowerCase() === item.email?.toLowerCase()));
    if (idx >= 0) {
      store.users[idx] = { ...store.users[idx], ...item };
      saveStore();
      return store.users[idx];
    }
    const { workspaces: nestedWorkspaces, ...userData } = item;
    const user = {
      id: userData.id || `user_${Date.now()}`,
      created_at: new Date().toISOString(),
      role: userData.role || "user",
      status: "active",
      plan: "free",
      email_verified_at: userData.email_verified_at !== undefined ? userData.email_verified_at : null,
      onboarded_at: userData.onboarded_at !== undefined ? userData.onboarded_at : null,
      ...userData,
    };
    store.users.unshift(user);
    if (nestedWorkspaces?.create) {
      if (!store.workspaces) store.workspaces = [];
      const toCreate = Array.isArray(nestedWorkspaces.create)
        ? nestedWorkspaces.create
        : [nestedWorkspaces.create];
      for (const w of toCreate) {
        store.workspaces.push({
          id: w.id || `ws-${Math.random().toString(36).slice(2, 10)}`,
          user_id: user.id,
          name: w.name || "Default",
          is_default: w.is_default ?? true,
          business_address: w.business_address ?? null,
          sending_status: w.sending_status ?? "active",
          pause_reason: w.pause_reason ?? null,
          paused_at: w.paused_at ?? null,
          paused_by: w.paused_by ?? null,
          created_at: new Date().toISOString(),
          ...w,
        });
      }
    }
    saveStore();
    return user;
  },
  updateUser: (idOrEmail: string, data: any) => {
    const store = loadStore();
    if (!store.users) store.users = [];
    const idx = store.users.findIndex((u) => u.id === idOrEmail || (u.email && u.email.toLowerCase() === idOrEmail?.toLowerCase()));
    if (idx >= 0) {
      store.users[idx] = { ...store.users[idx], ...data };
      saveStore();
      return store.users[idx];
    }
    return null;
  },
  deleteUser: (idOrEmail: string) => {
    const store = loadStore();
    if (!store.users) store.users = [];
    const idx = store.users.findIndex((u) => u.id === idOrEmail || (u.email && u.email.toLowerCase() === idOrEmail?.toLowerCase()));
    if (idx >= 0) {
      const deleted = store.users.splice(idx, 1)[0];
      const uid = deleted.id;
      const uemail = deleted.email?.toLowerCase();

      // Cascade in-memory cleanup across tables
      if (store.sessions) store.sessions = store.sessions.filter((s) => s.user_id !== uid);
      if (store.workspace_legal_acknowledgements) {
        store.workspace_legal_acknowledgements = store.workspace_legal_acknowledgements.filter(
          (a) => a.user_id !== uid
        );
      }
      if (store.workspaces) store.workspaces = store.workspaces.filter((w) => w.user_id !== uid);
      if (store.verification_tokens && uemail) store.verification_tokens = store.verification_tokens.filter((t) => t.identifier?.toLowerCase() !== uemail);
      if (store.api_keys) store.api_keys = store.api_keys.filter((k) => k.user_id !== uid);
      if (store.social_accounts) store.social_accounts = store.social_accounts.filter((a) => a.user_id !== uid);
      if (store.google_connections) store.google_connections = store.google_connections.filter((g) => g.user_id !== uid);
      if (store.social_campaigns) store.social_campaigns = store.social_campaigns.filter((c) => c.user_id !== uid);
      if (store.post_runs) store.post_runs = store.post_runs.filter((p) => p.user_id !== uid);
      if (store.email_accounts) store.email_accounts = store.email_accounts.filter((e) => e.user_id !== uid);
      if (store.account_limit_history) {
        store.account_limit_history = store.account_limit_history.filter((h) => h.user_id !== uid);
      }
      if (store.admin_actions) {
        store.admin_actions = store.admin_actions.map((a) => ({
          ...a,
          admin_id: a.admin_id === uid ? null : a.admin_id,
          target_user_id: a.target_user_id === uid ? null : a.target_user_id,
        }));
      }
      if (store.outreach_campaigns) store.outreach_campaigns = store.outreach_campaigns.filter((c) => c.user_id !== uid);
      if (store.campaign_recipients) store.campaign_recipients = store.campaign_recipients.filter((r) => r.user_id !== uid);
      if (store.email_messages) store.email_messages = store.email_messages.filter((m) => m.user_id !== uid);
      if (store.scheduled_replies) store.scheduled_replies = store.scheduled_replies.filter((sr) => sr.user_id !== uid);
      if (store.followup_sequences) store.followup_sequences = store.followup_sequences.filter((s) => s.user_id !== uid);
      if ((store as any).leads) (store as any).leads = (store as any).leads.filter((l: any) => l.user_id !== uid);
      if ((store as any).lead_searches) (store as any).lead_searches = (store as any).lead_searches.filter((ls: any) => ls.user_id !== uid);
      if ((store as any).assets) (store as any).assets = (store as any).assets.filter((a: any) => a.user_id !== uid);
      if (store.warmup_logs) store.warmup_logs = store.warmup_logs.filter((w: any) => w.user_id !== uid);
      if (store.tracking_domains) store.tracking_domains = store.tracking_domains.filter((td: any) => td.user_id !== uid);
      if (store.suppressions) store.suppressions = store.suppressions.filter((s: any) => s.user_id !== uid);
      if (store.subscriptions) store.subscriptions = store.subscriptions.filter((s: any) => s.user_id !== uid);
      if (store.payments) store.payments = store.payments.filter((p: any) => p.user_id !== uid);
      if (store.usage_counters) store.usage_counters = store.usage_counters.filter((u: any) => u.user_id !== uid);

      saveStore();
      return deleted;
    }
    return null;
  },

  // --- Sessions ---
  getSessions: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.sessions) store.sessions = [];
    return filter ? store.sessions.filter(filter) : store.sessions;
  },
  findSession: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.sessions) store.sessions = [];
    const sess = store.sessions.find(filter);
    if (!sess) return null;
    return {
      ...sess,
      expires_at: sess.expires_at ? new Date(sess.expires_at) : new Date(Date.now() + 30 * 86400000),
    };
  },
  saveSession: (item: any) => {
    const store = loadStore();
    if (!store.sessions) store.sessions = [];
    const idx = store.sessions.findIndex((s) => s.id === item.id || s.token_hash === item.token_hash);
    if (idx >= 0) {
      store.sessions[idx] = { ...store.sessions[idx], ...item };
      saveStore();
      return store.sessions[idx];
    }
    const sess = {
      id: item.id || `sess_${Date.now()}`,
      created_at: new Date().toISOString(),
      ...item,
    };
    store.sessions.unshift(sess);
    saveStore();
    return sess;
  },
  updateSession: (id: string, data: any) => {
    const store = loadStore();
    if (!store.sessions) store.sessions = [];
    const idx = store.sessions.findIndex((s) => s.id === id);
    if (idx >= 0) {
      store.sessions[idx] = { ...store.sessions[idx], ...data };
      saveStore();
      return store.sessions[idx];
    }
    return null;
  },
  deleteSessions: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.sessions) store.sessions = [];
    store.sessions = store.sessions.filter((s) => !filter(s));
    saveStore();
  },

  // --- Verification Tokens ---
  getVerificationTokens: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.verification_tokens) store.verification_tokens = [];
    return filter ? store.verification_tokens.filter(filter) : store.verification_tokens;
  },
  findVerificationToken: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.verification_tokens) store.verification_tokens = [];
    return store.verification_tokens.find(filter) || null;
  },
  saveVerificationToken: (item: any) => {
    const store = loadStore();
    if (!store.verification_tokens) store.verification_tokens = [];
    const idx = store.verification_tokens.findIndex((t) => t.id === item.id || (t.token_hash && t.token_hash === item.token_hash));
    if (idx >= 0) {
      store.verification_tokens[idx] = { ...store.verification_tokens[idx], ...item };
      saveStore();
      return store.verification_tokens[idx];
    }
    const token = {
      id: item.id || `vt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      created_at: new Date(),
      ...item,
    };
    store.verification_tokens.push(token);
    saveStore();
    return token;
  },
  updateVerificationToken: (idOrHash: string, data: any) => {
    const store = loadStore();
    if (!store.verification_tokens) store.verification_tokens = [];
    const idx = store.verification_tokens.findIndex((t) => t.id === idOrHash || t.token_hash === idOrHash);
    if (idx >= 0) {
      store.verification_tokens[idx] = { ...store.verification_tokens[idx], ...data };
      saveStore();
      return store.verification_tokens[idx];
    }
    return null;
  },
  updateManyVerificationTokens: (filter: (t: any) => boolean, data: any) => {
    const store = loadStore();
    if (!store.verification_tokens) store.verification_tokens = [];
    let count = 0;
    for (let i = 0; i < store.verification_tokens.length; i++) {
      if (filter(store.verification_tokens[i])) {
        store.verification_tokens[i] = { ...store.verification_tokens[i], ...data };
        count++;
      }
    }
    saveStore();
    return count;
  },
  deleteManyVerificationTokens: (filter: (t: any) => boolean) => {
    const store = loadStore();
    if (!store.verification_tokens) store.verification_tokens = [];
    const initialLen = store.verification_tokens.length;
    store.verification_tokens = store.verification_tokens.filter((t) => !filter(t));
    saveStore();
    return initialLen - store.verification_tokens.length;
  },

  // --- Social Accounts ---
  getSocialAccounts: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    return filter ? store.social_accounts.filter(filter) : store.social_accounts;
  },
  findSocialAccount: (filter: (item: any) => boolean) => {
    const store = loadStore();
    return store.social_accounts.find(filter) || null;
  },
  saveSocialAccount: (item: any) => {
    const store = loadStore();
    const idx = store.social_accounts.findIndex(
      (a) =>
        (item.id && a.id === item.id) ||
        (a.user_id === item.user_id && a.provider === item.provider && a.external_id === item.external_id)
    );
    if (idx >= 0) {
      const merged: Record<string, any> = { ...store.social_accounts[idx], updated_at: new Date().toISOString() };
      for (const [k, v] of Object.entries(item)) {
        if (v !== undefined) merged[k] = v;
      }
      store.social_accounts[idx] = merged;
    } else {
      store.social_accounts.push({
        id: item.id || `acc-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.social_accounts[idx] : store.social_accounts[store.social_accounts.length - 1];
  },
  deleteSocialAccount: (id: string, userId?: string) => {
    const store = loadStore();
    store.social_accounts = store.social_accounts.filter(
      (a) => !(a.id === id && (!userId || a.user_id === userId))
    );
    saveStore();
  },

  // --- Google Connections ---
  getGoogleConnections: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.google_connections) store.google_connections = [];
    return filter ? store.google_connections.filter(filter) : store.google_connections;
  },
  findGoogleConnection: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.google_connections) store.google_connections = [];
    return store.google_connections.find(filter) || null;
  },
  saveGoogleConnection: (item: any) => {
    const store = loadStore();
    if (!store.google_connections) store.google_connections = [];
    const idx = store.google_connections.findIndex(
      (g) =>
        (item.id && g.id === item.id) ||
        (g.user_id === item.user_id && g.google_email === item.google_email)
    );
    if (idx >= 0) {
      const merged: Record<string, any> = { ...store.google_connections[idx] };
      for (const [k, v] of Object.entries(item)) {
        if (v !== undefined) merged[k] = v;
      }
      store.google_connections[idx] = merged;
    } else {
      store.google_connections.push({
        id: item.id || `gconn-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        scopes: [],
        status: "active",
        ...item,
      });
    }
    saveStore();
    return idx >= 0
      ? store.google_connections[idx]
      : store.google_connections[store.google_connections.length - 1];
  },
  deleteGoogleConnections: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.google_connections) store.google_connections = [];
    const before = store.google_connections.length;
    store.google_connections = store.google_connections.filter((g) => !filter(g));
    saveStore();
    return { count: before - store.google_connections.length };
  },

  // --- Social Campaigns ---
  getCampaigns: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    return filter ? store.social_campaigns.filter(filter) : store.social_campaigns;
  },
  findCampaign: (filter: (item: any) => boolean) => {
    const store = loadStore();
    return store.social_campaigns.find(filter) || null;
  },
  saveCampaign: (item: any) => {
    const store = loadStore();
    const idx = store.social_campaigns.findIndex((c) => c.id === item.id);
    if (idx >= 0) {
      store.social_campaigns[idx] = { ...store.social_campaigns[idx], ...item, updated_at: new Date().toISOString() };
    } else {
      store.social_campaigns.unshift({
        id: item.id || `camp-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        status: "active",
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.social_campaigns[idx] : store.social_campaigns[0];
  },
  deleteCampaign: (id: string, userId?: string) => {
    const store = loadStore();
    store.social_campaigns = store.social_campaigns.filter(
      (c) => !(c.id === id && (!userId || c.user_id === userId))
    );
    store.post_runs = store.post_runs.filter((p) => p.campaign_id !== id);
    saveStore();
  },

  // --- Post Runs ---
  getPostRuns: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    return filter ? store.post_runs.filter(filter) : store.post_runs;
  },
  findPostRun: (filter: (item: any) => boolean) => {
    const store = loadStore();
    return store.post_runs.find(filter) || null;
  },
  savePostRun: (item: any) => {
    const store = loadStore();
    const idx = store.post_runs.findIndex((p) => p.id === item.id);
    if (idx >= 0) {
      store.post_runs[idx] = { ...store.post_runs[idx], ...item, updated_at: new Date().toISOString() };
    } else {
      store.post_runs.unshift({
        id: item.id || `post-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.post_runs[idx] : store.post_runs[0];
  },
  deletePostRun: (id: string, userId?: string) => {
    const store = loadStore();
    store.post_runs = store.post_runs.filter(
      (p) => !(p.id === id && (!userId || p.user_id === userId))
    );
    saveStore();
  },

  // --- API Keys ---
  getApiKeys: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    return filter ? store.api_keys.filter(filter) : store.api_keys;
  },
  findApiKey: (filter: (item: any) => boolean) => {
    const store = loadStore();
    return store.api_keys.find(filter) || null;
  },
  saveApiKey: (item: any) => {
    const store = loadStore();
    const idx = store.api_keys.findIndex((k) => k.id === item.id);
    if (idx >= 0) {
      store.api_keys[idx] = { ...store.api_keys[idx], ...item };
    } else {
      store.api_keys.unshift({
        id: item.id || `key-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        status: "active",
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.api_keys[idx] : store.api_keys[0];
  },
  deleteApiKey: (id: string) => {
    const store = loadStore();
    store.api_keys = store.api_keys.filter((k) => k.id !== id);
    saveStore();
  },

  // --- Email Accounts ---
  getEmailAccounts: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.email_accounts) store.email_accounts = [];
    return filter ? store.email_accounts.filter(filter) : store.email_accounts;
  },
  findEmailAccount: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.email_accounts) store.email_accounts = [];
    return store.email_accounts.find(filter) || null;
  },
  saveEmailAccount: (item: any) => {
    const store = loadStore();
    if (!store.email_accounts) store.email_accounts = [];
    const idx = store.email_accounts.findIndex((a) => a.id === item.id || (a.user_id === item.user_id && a.from_email === item.from_email));
    if (idx >= 0) {
      store.email_accounts[idx] = { ...store.email_accounts[idx], ...item, updated_at: new Date().toISOString() };
    } else {
      store.email_accounts.unshift({
        id: item.id || `ea-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        status: item.status || "active",
        hourly_limit: item.hourly_limit ?? 25,
        daily_limit: item.daily_limit ?? 150,
        last_polled_at: item.last_polled_at ?? null,
        last_error: item.last_error ?? null,
        imap_check_status: item.imap_check_status ?? null,
        imap_checked_at: item.imap_checked_at ?? null,
        imap_check_error: item.imap_check_error ?? null,
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.email_accounts[idx] : store.email_accounts[0];
  },
  deleteEmailAccount: (id: string) => {
    const store = loadStore();
    if (!store.email_accounts) store.email_accounts = [];
    store.email_accounts = store.email_accounts.filter((a) => a.id !== id);
    saveStore();
  },

  // --- Outreach Campaigns ---
  getOutreachCampaigns: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.outreach_campaigns) store.outreach_campaigns = [];
    return filter ? store.outreach_campaigns.filter(filter) : store.outreach_campaigns;
  },
  findOutreachCampaign: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.outreach_campaigns) store.outreach_campaigns = [];
    return store.outreach_campaigns.find(filter) || null;
  },
  saveOutreachCampaign: (item: any) => {
    const store = loadStore();
    if (!store.outreach_campaigns) store.outreach_campaigns = [];
    const idx = store.outreach_campaigns.findIndex((c) => c.id === item.id);
    if (idx >= 0) {
      store.outreach_campaigns[idx] = { ...store.outreach_campaigns[idx], ...item, updated_at: new Date().toISOString() };
    } else {
      store.outreach_campaigns.unshift({
        id: item.id || `oc-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        status: item.status || "draft",
        dispatched_count: item.dispatched_count ?? 0,
        initial_sent_count: item.initial_sent_count ?? 0,
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.outreach_campaigns[idx] : store.outreach_campaigns[0];
  },
  deleteOutreachCampaign: (id: string) => {
    const store = loadStore();
    if (!store.outreach_campaigns) store.outreach_campaigns = [];
    store.outreach_campaigns = store.outreach_campaigns.filter((c) => c.id !== id);
    saveStore();
  },

  // --- Campaign Recipients ---
  getRecipients: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.campaign_recipients) store.campaign_recipients = [];
    return filter ? store.campaign_recipients.filter(filter) : store.campaign_recipients;
  },
  findRecipient: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.campaign_recipients) store.campaign_recipients = [];
    return store.campaign_recipients.find(filter) || null;
  },
  saveRecipient: (item: any) => {
    const store = loadStore();
    if (!store.campaign_recipients) store.campaign_recipients = [];
    const idx = store.campaign_recipients.findIndex((r) => r.id === item.id);
    if (idx >= 0) {
      store.campaign_recipients[idx] = { ...store.campaign_recipients[idx], ...item };
    } else {
      store.campaign_recipients.push({
        id: item.id || `cr-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        status: item.status || "queued",
        current_step: 0,
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.campaign_recipients[idx] : store.campaign_recipients[store.campaign_recipients.length - 1];
  },

  // --- Suppressions ---
  getSuppressions: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.suppressions) store.suppressions = [];
    return filter ? store.suppressions.filter(filter) : store.suppressions;
  },
  saveSuppression: (item: any) => {
    const store = loadStore();
    if (!store.suppressions) store.suppressions = [];
    const idx = store.suppressions.findIndex((s) => s.user_id === item.user_id && s.email === item.email);
    if (idx < 0) {
      store.suppressions.push({
        id: item.id || `sup-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        ...item,
      });
    }
    saveStore();
    return item;
  },

  // --- Campaign Steps (Follow-up Steps) ---
  getCampaignSteps: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.campaign_steps) store.campaign_steps = [];
    return filter ? store.campaign_steps.filter(filter) : store.campaign_steps;
  },
  findCampaignStep: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.campaign_steps) store.campaign_steps = [];
    return store.campaign_steps.find(filter) || null;
  },
  saveCampaignStep: (item: any) => {
    const store = loadStore();
    if (!store.campaign_steps) store.campaign_steps = [];
    const idx = store.campaign_steps.findIndex(
      (s) => (item.id && s.id === item.id) || (s.campaign_id === item.campaign_id && s.step_no === item.step_no)
    );
    if (idx >= 0) {
      store.campaign_steps[idx] = { ...store.campaign_steps[idx], ...item };
    } else {
      store.campaign_steps.push({
        id: item.id || `cs-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        delay_days: 3,
        mode: "custom",
        sent_count: item.sent_count ?? 0,
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.campaign_steps[idx] : store.campaign_steps[store.campaign_steps.length - 1];
  },
  deleteCampaignSteps: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.campaign_steps) store.campaign_steps = [];
    const beforeCount = store.campaign_steps.length;
    store.campaign_steps = filter ? store.campaign_steps.filter((s) => !filter(s)) : [];
    saveStore();
    return { count: beforeCount - store.campaign_steps.length };
  },

  // --- Campaign Variants (A/B Testing) ---
  getCampaignVariants: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.campaign_variants) store.campaign_variants = [];
    return filter ? store.campaign_variants.filter(filter) : store.campaign_variants;
  },
  findCampaignVariant: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.campaign_variants) store.campaign_variants = [];
    return store.campaign_variants.find(filter) || null;
  },
  saveCampaignVariant: (item: any) => {
    const store = loadStore();
    if (!store.campaign_variants) store.campaign_variants = [];
    const idx = store.campaign_variants.findIndex((v) => v.id === item.id);
    if (idx >= 0) {
      store.campaign_variants[idx] = { ...store.campaign_variants[idx], ...item };
    } else {
      store.campaign_variants.push({
        id: item.id || `cv-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        step_no: 0,
        weight: 50,
        is_active: true,
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.campaign_variants[idx] : store.campaign_variants[store.campaign_variants.length - 1];
  },
  deleteCampaignVariant: (id: string) => {
    const store = loadStore();
    if (!store.campaign_variants) store.campaign_variants = [];
    store.campaign_variants = store.campaign_variants.filter((v) => v.id !== id);
    // Mimic ON DELETE SET NULL
    for (const r of store.campaign_recipients || []) {
      if (r.variant_id === id) r.variant_id = null;
    }
    for (const m of store.email_messages || []) {
      if (m.variant_id === id) m.variant_id = null;
    }
    for (const te of store.tracking_events || []) {
      if (te.variant_id === id) te.variant_id = null;
    }
    saveStore();
  },

  // --- Tracking Events ---
  getTrackingEvents: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.tracking_events) store.tracking_events = [];
    return filter ? store.tracking_events.filter(filter) : store.tracking_events;
  },
  saveTrackingEvent: (item: any) => {
    const store = loadStore();
    if (!store.tracking_events) store.tracking_events = [];
    const newEvent = {
      id: item.id || `te-${Math.random().toString(36).slice(2, 10)}`,
      created_at: new Date().toISOString(),
      ...item,
    };
    store.tracking_events.push(newEvent);
    saveStore();
    return newEvent;
  },

  // --- Lead Searches ---
  getLeadSearches: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.lead_searches) store.lead_searches = [];
    return filter ? store.lead_searches.filter(filter) : store.lead_searches;
  },
  findLeadSearch: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.lead_searches) store.lead_searches = [];
    return store.lead_searches.find(filter) || null;
  },
  saveLeadSearch: (item: any) => {
    const store = loadStore();
    if (!store.lead_searches) store.lead_searches = [];
    const idx = store.lead_searches.findIndex((s) => s.id === item.id);
    if (idx >= 0) {
      store.lead_searches[idx] = { ...store.lead_searches[idx], ...item };
    } else {
      store.lead_searches.unshift({
        id: item.id || `ls-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        status: item.status || "queued",
        found_count: 0,
        enriched_count: 0,
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.lead_searches[idx] : store.lead_searches[0];
  },

  // --- Leads ---
  getLeads: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.leads) store.leads = [];
    return filter ? store.leads.filter(filter) : store.leads;
  },
  findLead: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.leads) store.leads = [];
    return store.leads.find(filter) || null;
  },
  saveLead: (item: any) => {
    const store = loadStore();
    if (!store.leads) store.leads = [];
    // Deduplicate by user_id and dedupe_key (when present)
    const idx = store.leads.findIndex(
      (l) => l.user_id === item.user_id && Boolean(item.dedupe_key) && l.dedupe_key === item.dedupe_key
    );
    if (idx >= 0) {
      store.leads[idx] = { ...store.leads[idx], ...item };
      saveStore();
      return store.leads[idx];
    }
    const newLead = {
      id: item.id || `lead-${Math.random().toString(36).slice(2, 10)}`,
      collected_at: new Date().toISOString(),
      status: item.status || "new",
      email_source: item.email_source ?? null,
      email_verification_status: item.email_verification_status ?? null,
      email_verification_provider: item.email_verification_provider ?? null,
      email_verified_at: item.email_verified_at ?? null,
      additional_emails: Array.isArray(item.additional_emails) ? item.additional_emails : [],
      ...item,
    };
    store.leads.unshift(newLead);
    saveStore();
    return newLead;
  },
  updateLead: (id: string, data: any) => {
    const store = loadStore();
    if (!store.leads) store.leads = [];
    const idx = store.leads.findIndex((l) => l.id === id);
    if (idx >= 0) {
      store.leads[idx] = { ...store.leads[idx], ...data, updated_at: new Date().toISOString() };
      saveStore();
      return store.leads[idx];
    }
    return null;
  },

  // --- Email Messages ---
  getEmailMessages: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.email_messages) store.email_messages = [];
    return filter ? store.email_messages.filter(filter) : store.email_messages;
  },
  saveEmailMessage: (item: any) => {
    const store = loadStore();
    if (!store.email_messages) store.email_messages = [];
    const idx = item.id ? store.email_messages.findIndex((m) => m.id === item.id) : -1;
    if (idx >= 0) {
      store.email_messages[idx] = { ...store.email_messages[idx], ...item };
      saveStore();
      return store.email_messages[idx];
    }
    const msg = {
      id: item.id || `msg-${Math.random().toString(36).slice(2, 10)}`,
      created_at: new Date().toISOString(),
      sent_at: item.sent_at || new Date().toISOString(),
      ...item,
    };
    store.email_messages.unshift(msg);
    saveStore();
    return msg;
  },

  // --- Followup Sequences ---
  getFollowupSequences: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.followup_sequences) store.followup_sequences = [];
    return filter ? store.followup_sequences.filter(filter) : store.followup_sequences;
  },
  findFollowupSequence: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.followup_sequences) store.followup_sequences = [];
    return store.followup_sequences.find(filter) || null;
  },
  saveFollowupSequence: (item: any) => {
    const store = loadStore();
    if (!store.followup_sequences) store.followup_sequences = [];
    const idx = store.followup_sequences.findIndex(
      (s) => s.id === item.id || (s.campaign_id && s.campaign_id === item.campaign_id)
    );
    if (idx >= 0) {
      store.followup_sequences[idx] = { ...store.followup_sequences[idx], ...item };
    } else {
      store.followup_sequences.unshift({
        id: item.id || `seq-${Math.random().toString(36).slice(2, 10)}`,
        created_at: new Date().toISOString(),
        status: item.status || "active",
        steps: [],
        ...item,
      });
    }
    saveStore();
    return idx >= 0 ? store.followup_sequences[idx] : store.followup_sequences[0];
  },
  getAuditLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.admin_audit_logs) store.admin_audit_logs = [];
    return filter ? store.admin_audit_logs.filter(filter) : store.admin_audit_logs;
  },
  saveAuditLog: (log: any) => {
    const store = loadStore();
    if (!store.admin_audit_logs) store.admin_audit_logs = [];
    const item = {
      id: log.id || `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      created_at: new Date(),
      ...log,
    };
    store.admin_audit_logs.unshift(item);
    saveStore();
    return item;
  },
  deleteAuditLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.admin_audit_logs) store.admin_audit_logs = [];
    if (!filter) {
      const count = store.admin_audit_logs.length;
      store.admin_audit_logs = [];
      saveStore();
      return { count };
    }
    const beforeCount = store.admin_audit_logs.length;
    store.admin_audit_logs = store.admin_audit_logs.filter((item) => !filter(item));
    saveStore();
    return { count: beforeCount - store.admin_audit_logs.length };
  },

  // --- Activity Logs ---
  getActivityLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.activity_logs) store.activity_logs = [];
    return filter ? store.activity_logs.filter(filter) : [...store.activity_logs];
  },
  saveActivityLog: (log: any) => {
    const store = loadStore();
    if (!store.activity_logs) store.activity_logs = [];
    const item = {
      id: log.id || `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      created_at: new Date().toISOString(),
      ...log,
    };
    store.activity_logs.unshift(item);
    saveStore();
    return item;
  },
  deleteActivityLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.activity_logs) store.activity_logs = [];
    if (!filter) {
      const count = store.activity_logs.length;
      store.activity_logs = [];
      saveStore();
      return { count };
    }
    const beforeCount = store.activity_logs.length;
    store.activity_logs = store.activity_logs.filter((item) => !filter(item));
    saveStore();
    return { count: beforeCount - store.activity_logs.length };
  },

  // --- Plans & Limits ---
  getPlans: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.plans) store.plans = [];
    return filter ? store.plans.filter(filter) : store.plans;
  },
  findPlan: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.plans) store.plans = [];
    return store.plans.find(filter) || null;
  },
  savePlan: (item: any) => {
    const store = loadStore();
    if (!store.plans) store.plans = [];
    const idx = store.plans.findIndex((p) => p.id === item.id || (p.slug && p.slug === item.slug));
    if (idx >= 0) {
      store.plans[idx] = { ...store.plans[idx], ...item, updated_at: new Date().toISOString() };
      saveStore();
      return store.plans[idx];
    }
    const newPlan = {
      id: item.id || `plan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      is_active: item.is_active !== undefined ? item.is_active : true,
      features: item.features || [],
      monthly_leads: item.monthly_leads ?? 100,
      monthly_social_posts: item.monthly_social_posts ?? 30,
      monthly_outreach_emails: item.monthly_outreach_emails ?? 100,
      max_social_accounts: item.max_social_accounts ?? 2,
      max_email_accounts: item.max_email_accounts ?? 1,
      max_campaigns: item.max_campaigns ?? 2,
      ...item,
    };
    store.plans.push(newPlan);
    saveStore();
    return newPlan;
  },
  updatePlan: (id: string, data: any) => {
    const store = loadStore();
    if (!store.plans) store.plans = [];
    const idx = store.plans.findIndex((p) => p.id === id || p.slug === id);
    if (idx >= 0) {
      store.plans[idx] = { ...store.plans[idx], ...data, updated_at: new Date().toISOString() };
      saveStore();
      return store.plans[idx];
    }
    return null;
  },
  deletePlan: (id: string) => {
    const store = loadStore();
    if (!store.plans) store.plans = [];
    const idx = store.plans.findIndex((p) => p.id === id || p.slug === id);
    if (idx >= 0) {
      const removed = store.plans.splice(idx, 1)[0];
      saveStore();
      return removed;
    }
    return null;
  },

  // --- User Limit Overrides ---
  getUserLimitOverrides: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.user_limit_overrides) store.user_limit_overrides = [];
    return filter ? store.user_limit_overrides.filter(filter) : store.user_limit_overrides;
  },
  findUserLimitOverride: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.user_limit_overrides) store.user_limit_overrides = [];
    return store.user_limit_overrides.find(filter) || null;
  },
  saveUserLimitOverride: (item: any) => {
    const store = loadStore();
    if (!store.user_limit_overrides) store.user_limit_overrides = [];
    const idx = store.user_limit_overrides.findIndex((o) => o.user_id === item.user_id);
    if (idx >= 0) {
      store.user_limit_overrides[idx] = { ...store.user_limit_overrides[idx], ...item, updated_at: new Date().toISOString() };
      saveStore();
      return store.user_limit_overrides[idx];
    }
    const newOverride = {
      id: item.id || `ovr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...item,
    };
    store.user_limit_overrides.push(newOverride);
    saveStore();
    return newOverride;
  },
  deleteUserLimitOverride: (userId: string) => {
    const store = loadStore();
    if (!store.user_limit_overrides) store.user_limit_overrides = [];
    const idx = store.user_limit_overrides.findIndex((o) => o.user_id === userId);
    if (idx >= 0) {
      const removed = store.user_limit_overrides.splice(idx, 1)[0];
      saveStore();
      return removed;
    }
    return null;
  },

  // --- Usage Counters ---
  getUsageCounters: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.usage_counters) store.usage_counters = [];
    return filter ? store.usage_counters.filter(filter) : store.usage_counters;
  },
  findUsageCounter: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.usage_counters) store.usage_counters = [];
    return store.usage_counters.find(filter) || null;
  },
  saveUsageCounter: (item: any) => {
    const store = loadStore();
    if (!store.usage_counters) store.usage_counters = [];
    const idx = store.usage_counters.findIndex(
      (c) =>
        (item.id && c.id === item.id) ||
        (c.user_id === item.user_id && c.resource === item.resource && c.period === item.period)
    );
    if (idx >= 0) {
      store.usage_counters[idx] = {
        ...store.usage_counters[idx],
        ...item,
        updated_at: new Date().toISOString(),
      };
      saveStore();
      return store.usage_counters[idx];
    }
    const newCounter = {
      id: item.id || `uc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      quantity: item.quantity || 0,
      ...item,
    };
    store.usage_counters.push(newCounter);
    saveStore();
    return newCounter;
  },
  incrementUsageCounter: (userId: string, resource: string, period: string, amount: number) => {
    const store = loadStore();
    if (!store.usage_counters) store.usage_counters = [];
    const idx = store.usage_counters.findIndex(
      (c) => c.user_id === userId && c.resource === resource && c.period === period
    );
    if (idx >= 0) {
      store.usage_counters[idx].quantity = (store.usage_counters[idx].quantity || 0) + amount;
      store.usage_counters[idx].updated_at = new Date().toISOString();
      saveStore();
      return store.usage_counters[idx];
    }
    const newCounter = {
      id: `uc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      user_id: userId,
      resource,
      period,
      quantity: amount,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    store.usage_counters.push(newCounter);
    saveStore();
    return newCounter;
  },
  deleteUsageCounters: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.usage_counters) store.usage_counters = [];
    if (!filter) {
      const count = store.usage_counters.length;
      store.usage_counters = [];
      saveStore();
      return { count };
    }
    const beforeCount = store.usage_counters.length;
    store.usage_counters = store.usage_counters.filter((item) => !filter(item));
    saveStore();
    return { count: beforeCount - store.usage_counters.length };
  },

  // Subscriptions
  getSubscriptions: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.subscriptions) store.subscriptions = [];
    return filter ? store.subscriptions.filter(filter) : [...store.subscriptions];
  },
  findSubscription: (predicate: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.subscriptions) store.subscriptions = [];
    return store.subscriptions.find(predicate) || null;
  },
  saveSubscription: (item: any) => {
    const store = loadStore();
    if (!store.subscriptions) store.subscriptions = [];
    const idx = store.subscriptions.findIndex((s) => s.id === item.id);
    if (idx >= 0) {
      store.subscriptions[idx] = {
        ...store.subscriptions[idx],
        ...item,
        updated_at: new Date().toISOString(),
      };
      saveStore();
      return store.subscriptions[idx];
    }
    const newSub = {
      id: item.id || `sub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      status: item.status || "active",
      cancel_at_period_end: Boolean(item.cancel_at_period_end),
      provider: item.provider || "manual",
      ...item,
    };
    store.subscriptions.push(newSub);
    saveStore();
    return newSub;
  },
  deleteSubscription: (id: string) => {
    const store = loadStore();
    if (!store.subscriptions) store.subscriptions = [];
    store.subscriptions = store.subscriptions.filter((s) => s.id !== id);
    saveStore();
  },

  // Payments
  getPayments: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.payments) store.payments = [];
    return filter ? store.payments.filter(filter) : [...store.payments];
  },
  findPayment: (predicate: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.payments) store.payments = [];
    return store.payments.find(predicate) || null;
  },
  savePayment: (item: any) => {
    const store = loadStore();
    if (!store.payments) store.payments = [];
    const idx = store.payments.findIndex((p) => p.id === item.id || (item.invoice_number && p.invoice_number === item.invoice_number));
    if (idx >= 0) {
      store.payments[idx] = {
        ...store.payments[idx],
        ...item,
        updated_at: new Date().toISOString(),
      };
      saveStore();
      return store.payments[idx];
    }
    const newPayment = {
      id: item.id || `pay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      invoice_number: item.invoice_number || `INV-${new Date().toISOString().slice(0, 7).replace("-", "")}-${Math.floor(1000 + Math.random() * 9000)}`,
      currency: item.currency || "USD",
      status: item.status || "succeeded",
      provider: item.provider || "manual",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...item,
    };
    store.payments.push(newPayment);
    saveStore();
    return newPayment;
  },
  updateManyPayments: (filter: (item: any) => boolean, data: any) => {
    const store = loadStore();
    if (!store.payments) store.payments = [];
    let count = 0;
    store.payments = store.payments.map((p) => {
      if (filter(p)) {
        count++;
        return { ...p, ...data, updated_at: new Date().toISOString() };
      }
      return p;
    });
    saveStore();
    return { count };
  },

  // --- Notifications ---
  getNotifications: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!(store as any).notifications) (store as any).notifications = [];
    const list = (store as any).notifications as any[];
    return filter ? list.filter(filter) : list;
  },
  findNotification: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!(store as any).notifications) (store as any).notifications = [];
    return ((store as any).notifications as any[]).find(filter) || null;
  },
  saveNotification: (item: any) => {
    const store = loadStore();
    if (!(store as any).notifications) (store as any).notifications = [];
    const notif = {
      id: item.id || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(),
      read_at: null,
      emailed_at: null,
      ...item,
    };
    ((store as any).notifications as any[]).unshift(notif);
    saveStore();
    return notif;
  },

  // Processed Webhooks
  findProcessedEvent: (predicate: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.processed_webhook_events) store.processed_webhook_events = [];
    return store.processed_webhook_events.find(predicate) || null;
  },
  saveProcessedEvent: (item: any) => {
    const store = loadStore();
    if (!store.processed_webhook_events) store.processed_webhook_events = [];
    const newEvent = {
      id: item.id || `pwe_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      processed_at: new Date().toISOString(),
      ...item,
    };
    store.processed_webhook_events.push(newEvent);
    saveStore();
    return newEvent;
  },

  // Error Logs
  getErrorLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.error_logs) store.error_logs = [];
    return filter ? store.error_logs.filter(filter) : [...store.error_logs];
  },
  findErrorLog: (predicate: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.error_logs) store.error_logs = [];
    return store.error_logs.find(predicate) || null;
  },
  saveErrorLog: (item: any) => {
    const store = loadStore();
    if (!store.error_logs) store.error_logs = [];
    const newLog = {
      id: item.id || `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(),
      ...item,
    };
    store.error_logs.push(newLog);
    saveStore();
    return newLog;
  },
  updateErrorLog: (id: string, updates: any) => {
    const store = loadStore();
    if (!store.error_logs) store.error_logs = [];
    const idx = store.error_logs.findIndex((l) => l.id === id);
    if (idx < 0) return null;
    store.error_logs[idx] = { ...store.error_logs[idx], ...updates };
    saveStore();
    return store.error_logs[idx];
  },
  deleteErrorLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.error_logs) store.error_logs = [];
    if (!filter) {
      const count = store.error_logs.length;
      store.error_logs = [];
      saveStore();
      return { count };
    }
    const beforeCount = store.error_logs.length;
    store.error_logs = store.error_logs.filter((item) => !filter(item));
    saveStore();
    return { count: beforeCount - store.error_logs.length };
  },

  // System Settings
  getSystemSettings: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.system_settings) store.system_settings = [];
    return filter ? store.system_settings.filter(filter) : [...store.system_settings];
  },
  findSystemSetting: (predicate: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.system_settings) store.system_settings = [];
    return store.system_settings.find(predicate) || null;
  },
  upsertSystemSetting: (key: string, data: { value_enc: string }) => {
    const store = loadStore();
    if (!store.system_settings) store.system_settings = [];
    const idx = store.system_settings.findIndex((s) => s.key === key);
    const item = {
      key,
      value_enc: data.value_enc,
      updated_at: new Date().toISOString(),
    };
    if (idx >= 0) {
      store.system_settings[idx] = item;
    } else {
      store.system_settings.push(item);
    }
    saveStore();
    return item;
  },
  deleteSystemSettings: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.system_settings) store.system_settings = [];
    if (!filter) {
      const count = store.system_settings.length;
      store.system_settings = [];
      saveStore();
      return { count };
    }
    const beforeCount = store.system_settings.length;
    store.system_settings = store.system_settings.filter((item) => !filter(item));
    saveStore();
    return { count: beforeCount - store.system_settings.length };
  },

  // Apify Usage Logs
  getApifyUsageLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.apify_usage_logs) store.apify_usage_logs = [];
    return filter ? store.apify_usage_logs.filter(filter) : [...store.apify_usage_logs];
  },
  saveApifyUsageLog: (item: any) => {
    const store = loadStore();
    if (!store.apify_usage_logs) store.apify_usage_logs = [];
    const newLog = {
      id: item.id || `usage_log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      created_at: new Date().toISOString(),
      ...item,
    };
    store.apify_usage_logs.push(newLog);
    saveStore();
    return newLog;
  },

  // Apify Key Pool
  getApifyKeys: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.apify_keys) store.apify_keys = [];
    return filter ? store.apify_keys.filter(filter) : [...store.apify_keys];
  },
  findApifyKey: (predicate: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.apify_keys) store.apify_keys = [];
    return store.apify_keys.find(predicate) || null;
  },
  saveApifyKey: (item: any) => {
    const store = loadStore();
    if (!store.apify_keys) store.apify_keys = [];
    const newKey = {
      id: item.id || `apify_key_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      label: item.label || "Default Key",
      token_enc: item.token_enc,
      token_last4: item.token_last4,
      account_email: item.account_email || null,
      plan_name: item.plan_name || null,
      status: item.status || "active",
      max_concurrent_jobs: item.max_concurrent_jobs ?? 2,
      cooldown_until: item.cooldown_until || null,
      last_error_reason: item.last_error_reason || null,
      last_used_at: item.last_used_at || null,
      total_runs: item.total_runs ?? 0,
      total_cost_usd: item.total_cost_usd ?? 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...item,
    };
    store.apify_keys.push(newKey);
    saveStore();
    return newKey;
  },
  updateApifyKey: (id: string, updates: any) => {
    const store = loadStore();
    if (!store.apify_keys) store.apify_keys = [];
    const idx = store.apify_keys.findIndex((k) => k.id === id);
    if (idx < 0) return null;
    const current = store.apify_keys[idx];
    const resolved: any = { ...current };
    for (const [key, val] of Object.entries(updates)) {
      if (val && typeof val === "object" && !Array.isArray(val) && !(val instanceof Date)) {
        if ("increment" in val && typeof (val as any).increment === "number") {
          const curNum = Number(resolved[key]) || 0;
          resolved[key] = curNum + (val as any).increment;
        } else if ("decrement" in val && typeof (val as any).decrement === "number") {
          const curNum = Number(resolved[key]) || 0;
          resolved[key] = curNum - (val as any).decrement;
        } else if ("set" in val) {
          resolved[key] = (val as any).set;
        } else {
          resolved[key] = val;
        }
      } else {
        resolved[key] = val;
      }
    }
    resolved.updated_at = new Date().toISOString();
    store.apify_keys[idx] = resolved;
    saveStore();
    return store.apify_keys[idx];
  },
  deleteApifyKey: (id: string) => {
    const store = loadStore();
    if (!store.apify_keys) store.apify_keys = [];
    const before = store.apify_keys.length;
    store.apify_keys = store.apify_keys.filter((k) => k.id !== id);
    saveStore();
    return store.apify_keys.length < before;
  },
  deleteApifyKeys: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.apify_keys) store.apify_keys = [];
    if (!filter) {
      const count = store.apify_keys.length;
      store.apify_keys = [];
      saveStore();
      return { count };
    }
    const beforeCount = store.apify_keys.length;
    store.apify_keys = store.apify_keys.filter((item) => !filter(item));
    saveStore();
    return { count: beforeCount - store.apify_keys.length };
  },

  // --- Custom Tracking Domains ---
  getTrackingDomains: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.tracking_domains) store.tracking_domains = [];
    return filter ? store.tracking_domains.filter(filter) : store.tracking_domains;
  },
  findTrackingDomain: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.tracking_domains) store.tracking_domains = [];
    return store.tracking_domains.find(filter) || null;
  },
  saveTrackingDomain: (item: any) => {
    const store = loadStore();
    if (!store.tracking_domains) store.tracking_domains = [];
    const idx = store.tracking_domains.findIndex((d) => d.id === item.id);
    if (idx >= 0) {
      store.tracking_domains[idx] = {
        ...store.tracking_domains[idx],
        ...item,
        updated_at: new Date().toISOString(),
      };
    } else {
      store.tracking_domains.push({
        id: item.id || `td-${Math.random().toString(36).slice(2, 10)}`,
        status: "pending",
        is_default: false,
        last_checked_at: null,
        last_error: null,
        verified_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...item,
      });
    }
    saveStore();
    return idx >= 0
      ? store.tracking_domains[idx]
      : store.tracking_domains[store.tracking_domains.length - 1];
  },
  deleteTrackingDomain: (id: string) => {
    const store = loadStore();
    if (!store.tracking_domains) store.tracking_domains = [];
    store.tracking_domains = store.tracking_domains.filter((d) => d.id !== id);
    // Mimic ON DELETE SET NULL on outreach_campaigns
    for (const c of store.outreach_campaigns || []) {
      if (c.tracking_domain_id === id) c.tracking_domain_id = null;
    }
    saveStore();
  },

  // --- Self Warm-up Logs ---
  getWarmupLogs: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.warmup_logs) store.warmup_logs = [];
    return filter ? store.warmup_logs.filter(filter) : store.warmup_logs;
  },
  findWarmupLog: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.warmup_logs) store.warmup_logs = [];
    return store.warmup_logs.find(filter) || null;
  },
  saveWarmupLog: (item: any) => {
    const store = loadStore();
    if (!store.warmup_logs) store.warmup_logs = [];
    const idx = store.warmup_logs.findIndex((w) => w.id === item.id);
    if (idx >= 0) {
      store.warmup_logs[idx] = { ...store.warmup_logs[idx], ...item };
    } else {
      store.warmup_logs.push({
        id: item.id || `wu-${Math.random().toString(36).slice(2, 10)}`,
        status: item.status || "sent",
        reply_message_id: null,
        replied_at: null,
        error: null,
        sent_at: item.sent_at || new Date().toISOString(),
        created_at: new Date().toISOString(),
        ...item,
      });
    }
    saveStore();
    return idx >= 0
      ? store.warmup_logs[idx]
      : store.warmup_logs[store.warmup_logs.length - 1];
  },
  // --- Workspaces ---
  getWorkspaces: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.workspaces) store.workspaces = [];
    return filter ? store.workspaces.filter(filter) : store.workspaces;
  },
  findWorkspace: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.workspaces) store.workspaces = [];
    return store.workspaces.find(filter) || null;
  },
  saveWorkspace: (item: any) => {
    const store = loadStore();
    if (!store.workspaces) store.workspaces = [];
    const idx = store.workspaces.findIndex((w) => w.id === item.id);
    if (idx >= 0) {
      store.workspaces[idx] = { ...store.workspaces[idx], ...item };
    } else {
      store.workspaces.push({
        id: item.id || `ws-${Math.random().toString(36).slice(2, 10)}`,
        name: "Default",
        is_default: true,
        business_address: null,
        sending_status: "active",
        pause_reason: null,
        paused_at: null,
        paused_by: null,
        created_at: new Date().toISOString(),
        ...item,
      });
    }
    saveStore();
    return idx >= 0
      ? store.workspaces[idx]
      : store.workspaces[store.workspaces.length - 1];
  },
  updateWorkspace: (id: string, data: any) => {
    const store = loadStore();
    if (!store.workspaces) store.workspaces = [];
    const idx = store.workspaces.findIndex((w) => w.id === id);
    if (idx >= 0) {
      store.workspaces[idx] = { ...store.workspaces[idx], ...data };
      saveStore();
      return store.workspaces[idx];
    }
    return null;
  },

  // --- Workspace Legal Acknowledgements ---
  getLegalAcknowledgements: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.workspace_legal_acknowledgements) store.workspace_legal_acknowledgements = [];
    return filter
      ? store.workspace_legal_acknowledgements.filter(filter)
      : store.workspace_legal_acknowledgements;
  },
  findLegalAcknowledgement: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.workspace_legal_acknowledgements) store.workspace_legal_acknowledgements = [];
    return store.workspace_legal_acknowledgements.find(filter) || null;
  },
  saveLegalAcknowledgement: (item: any) => {
    const store = loadStore();
    if (!store.workspace_legal_acknowledgements) store.workspace_legal_acknowledgements = [];
    const idx = store.workspace_legal_acknowledgements.findIndex(
      (a) =>
        a.id === item.id ||
        (a.workspace_id === item.workspace_id && a.terms_version === item.terms_version)
    );
    if (idx >= 0) {
      store.workspace_legal_acknowledgements[idx] = {
        ...store.workspace_legal_acknowledgements[idx],
        ...item,
      };
    } else {
      store.workspace_legal_acknowledgements.push({
        id: item.id || `wla-${Math.random().toString(36).slice(2, 10)}`,
        accepted_at: item.accepted_at || new Date().toISOString(),
        ...item,
      });
    }
    saveStore();
    return idx >= 0
      ? store.workspace_legal_acknowledgements[idx]
      : store.workspace_legal_acknowledgements[store.workspace_legal_acknowledgements.length - 1];
  },

  // --- Account Limit History ---
  getLimitHistory: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.account_limit_history) store.account_limit_history = [];
    return filter ? store.account_limit_history.filter(filter) : store.account_limit_history;
  },
  saveLimitHistory: (item: any) => {
    const store = loadStore();
    if (!store.account_limit_history) store.account_limit_history = [];
    const entry = {
      id: item.id || `alh-${Math.random().toString(36).slice(2, 10)}`,
      date: item.date || new Date().toISOString(),
      created_at: new Date().toISOString(),
      ...item,
    };
    store.account_limit_history.unshift(entry);
    saveStore();
    return entry;
  },

  // --- Admin Actions ---
  getAdminActions: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.admin_actions) store.admin_actions = [];
    return filter ? store.admin_actions.filter(filter) : store.admin_actions;
  },
  saveAdminAction: (item: any) => {
    const store = loadStore();
    if (!store.admin_actions) store.admin_actions = [];
    const entry = {
      id: item.id || `aa-${Math.random().toString(36).slice(2, 10)}`,
      created_at: new Date().toISOString(),
      ...item,
    };
    store.admin_actions.unshift(entry);
    saveStore();
    return entry;
  },
  updateManyAdminActions: (filter: (item: any) => boolean, data: any) => {
    const store = loadStore();
    if (!store.admin_actions) store.admin_actions = [];
    let count = 0;
    store.admin_actions = store.admin_actions.map((item) => {
      if (filter(item)) {
        count++;
        return { ...item, ...data };
      }
      return item;
    });
    saveStore();
    return { count };
  },

  deleteWhere: (table: keyof StoreSchema, filter: (item: any) => boolean) => {
    const store = loadStore();
    const arr = (store[table] as any[]) || [];
    const removedIds = new Set<string>();
    const kept = arr.filter((item) => {
      const shouldDelete = filter(item);
      if (shouldDelete && item?.id) {
        removedIds.add(item.id);
      }
      return !shouldDelete;
    });
    const before = arr.length;
    (store as any)[table] = kept;
    if (table === "leads" && removedIds.size > 0) {
      if (Array.isArray(store.campaign_recipients)) {
        // Mimic ON DELETE SET NULL on campaign_recipients.lead_id
        for (const rec of store.campaign_recipients) {
          if (rec.lead_id && removedIds.has(rec.lead_id)) {
            rec.lead_id = null;
          }
        }
      }
      if (Array.isArray(store.lead_list_members)) {
        // Mimic ON DELETE CASCADE on lead_list_members.lead_id
        store.lead_list_members = store.lead_list_members.filter(
          (m) => !removedIds.has(m.lead_id)
        );
      }
    }
    if (table === "lead_lists" && removedIds.size > 0 && Array.isArray(store.lead_list_members)) {
      // Deleting a list cascades ONLY to lead_list_members, NEVER to leads
      store.lead_list_members = store.lead_list_members.filter(
        (m) => !removedIds.has(m.list_id)
      );
    }
    saveStore();
    return { count: before - kept.length };
  },

  // --- Outreach Campaign Accounts ---
  getOutreachCampaignAccounts: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.outreach_campaign_accounts) store.outreach_campaign_accounts = [];
    return filter ? store.outreach_campaign_accounts.filter(filter) : store.outreach_campaign_accounts;
  },
  saveOutreachCampaignAccount: (item: any) => {
    const store = loadStore();
    if (!store.outreach_campaign_accounts) store.outreach_campaign_accounts = [];
    const exists = store.outreach_campaign_accounts.some(
      (a) => a.campaign_id === item.campaign_id && a.email_account_id === item.email_account_id
    );
    if (!exists) {
      store.outreach_campaign_accounts.push({ ...item });
      saveStore();
    }
    return item;
  },

  // --- Outreach Templates ---
  getOutreachTemplates: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.outreach_templates) store.outreach_templates = [];
    return filter ? store.outreach_templates.filter(filter) : store.outreach_templates;
  },
  findOutreachTemplate: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.outreach_templates) store.outreach_templates = [];
    return store.outreach_templates.find(filter) || null;
  },
  saveOutreachTemplate: (item: any) => {
    const store = loadStore();
    if (!store.outreach_templates) store.outreach_templates = [];
    const now = new Date().toISOString();
    const idx = store.outreach_templates.findIndex((t) => t.id === item.id);
    if (idx >= 0) {
      store.outreach_templates[idx] = {
        ...store.outreach_templates[idx],
        ...item,
        updated_at: item.updated_at || now,
      };
      saveStore();
      return store.outreach_templates[idx];
    }
    const created = {
      id: item.id || `ot-${Math.random().toString(36).slice(2, 10)}`,
      created_at: item.created_at || now,
      updated_at: item.updated_at || now,
      ...item,
    };
    store.outreach_templates.unshift(created);
    saveStore();
    return created;
  },

  // --- Lead Lists & Members ---
  getLeadLists: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.lead_lists) store.lead_lists = [];
    return filter ? store.lead_lists.filter(filter) : store.lead_lists;
  },
  findLeadList: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.lead_lists) store.lead_lists = [];
    return store.lead_lists.find(filter) || null;
  },
  saveLeadList: (item: any) => {
    const store = loadStore();
    if (!store.lead_lists) store.lead_lists = [];
    const now = new Date().toISOString();
    const idx = store.lead_lists.findIndex((l) => l.id === item.id);
    if (idx >= 0) {
      store.lead_lists[idx] = {
        ...store.lead_lists[idx],
        ...item,
        updated_at: now,
      };
      saveStore();
      return store.lead_lists[idx];
    }
    const created = {
      id: item.id || `ll-${Math.random().toString(36).slice(2, 10)}`,
      created_at: item.created_at || now,
      updated_at: item.updated_at || now,
      ...item,
    };
    store.lead_lists.unshift(created);
    saveStore();
    return created;
  },
  getLeadListMembers: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.lead_list_members) store.lead_list_members = [];
    return filter ? store.lead_list_members.filter(filter) : store.lead_list_members;
  },
  saveLeadListMember: (item: any) => {
    const store = loadStore();
    if (!store.lead_list_members) store.lead_list_members = [];
    const exists = store.lead_list_members.some(
      (m) => m.list_id === item.list_id && m.lead_id === item.lead_id
    );
    if (exists) return null;
    const created = {
      id: item.id || `llm-${Math.random().toString(36).slice(2, 10)}`,
      added_at: item.added_at || new Date().toISOString(),
      ...item,
    };
    store.lead_list_members.push(created);
    saveStore();
    return created;
  },

  // --- Scheduled Replies ---
  getScheduledReplies: (filter?: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.scheduled_replies) store.scheduled_replies = [];
    return filter ? store.scheduled_replies.filter(filter) : store.scheduled_replies;
  },
  findScheduledReply: (filter: (item: any) => boolean) => {
    const store = loadStore();
    if (!store.scheduled_replies) store.scheduled_replies = [];
    return store.scheduled_replies.find(filter) || null;
  },
  saveScheduledReply: (item: any) => {
    const store = loadStore();
    if (!store.scheduled_replies) store.scheduled_replies = [];
    const now = new Date().toISOString();
    const idx = item.id ? store.scheduled_replies.findIndex((r) => r.id === item.id) : -1;
    if (idx >= 0) {
      store.scheduled_replies[idx] = {
        ...store.scheduled_replies[idx],
        ...item,
        updated_at: now,
      };
      saveStore();
      return store.scheduled_replies[idx];
    }
    const created = {
      id: item.id || `sched-${Math.random().toString(36).slice(2, 10)}`,
      status: item.status || "scheduled",
      user_timezone: item.user_timezone || "UTC",
      created_at: item.created_at || now,
      updated_at: item.updated_at || now,
      ...item,
    };
    store.scheduled_replies.unshift(created);
    saveStore();
    return created;
  },
};
