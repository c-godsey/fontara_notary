(() => {
  const CONFIG = window.DS_CONFIG;
  const STORAGE_KEY = 'gravity_demo_session_v1';
  const OAUTH_STATE_KEY = 'gravity_demo_oauth_state';
  // The only two templates this demo works with: the RON/notary template
  // (CONFIG.templateId) and this standard refinance-doc template.
  const STANDARD_TEMPLATE_ID = '0647bd28-063c-4037-8e1e-86980ca9453c';

  function proxyUrl(url) {
    return CONFIG.corsProxy + url;
  }

  function saveSession(data) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  // Helper to remove query params from URL after auth redirect
  function replaceUrlWithRedirect() {
    if (window.location.search) history.replaceState({}, document.title, CONFIG.redirectUri);
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Content for the placeholder tab opened synchronously on click (see
  // createAdhocRonEnvelopeTask) so the user sees a branded loading state
  // instead of a blank about:blank tab while the envelope is assembled.
  function notaryLoadingPageHtml() {
    return `<!doctype html><html><head><meta charset="utf-8"><title>Preparing notary session…</title><style>
html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;background:linear-gradient(160deg,#5230A2,#200A52);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#fff}
.card{text-align:center;max-width:320px;padding:0 24px}
.brand{font-size:15px;font-weight:600;letter-spacing:-0.01em;color:#44E0B7;margin-bottom:28px;text-transform:lowercase}
.spinner{width:40px;height:40px;margin:0 auto 20px;border:3px solid rgba(255,255,255,0.25);border-top-color:#44E0B7;border-radius:50%;animation:spin 0.8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
h1{font-size:16px;font-weight:600;margin:0 0 6px}
p{font-size:13px;color:rgba(255,255,255,0.65);margin:0;line-height:1.5}
</style></head><body><div class="card"><div class="brand">fontara</div><div class="spinner"></div><h1>Preparing your notary session…</h1><p>Hang tight — this usually takes just a few seconds.</p></div></body></html>`;
  }

  function notaryErrorPageHtml(message) {
    return `<!doctype html><html><head><meta charset="utf-8"><title>Couldn't start session</title><style>
html,body{height:100%;margin:0}
body{display:flex;align-items:center;justify-content:center;background:#F9F8FB;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#200A52}
.card{text-align:center;max-width:360px;padding:0 24px}
.icon{width:40px;height:40px;margin:0 auto 16px;border-radius:50%;background:#fee2e2;color:#991b1b;display:flex;align-items:center;justify-content:center;font-size:20px}
h1{font-size:16px;font-weight:600;margin:0 0 8px;color:#991b1b}
p{font-size:13px;color:#475569;line-height:1.5}
</style></head><body><div class="card"><div class="icon">!</div><h1>Couldn't start the notary session</h1><p>${escapeHtml(message)}</p></div></body></html>`;
  }

  async function exchangeCodeForToken(code) {
    const url = `${CONFIG.authServer}/oauth/token`;
    const headers = {
      'Authorization': 'Basic ' + btoa(`${CONFIG.integratorKey}:${CONFIG.clientSecret}`),
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: CONFIG.redirectUri,
    }).toString();
    const res = await fetch(proxyUrl(url), { method: 'POST', headers, body });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Token exchange failed (${res.status}): ${t}`);
    }
    return res.json();
  }

  async function refreshAccessToken(refresh_token) {
    const url = `${CONFIG.authServer}/oauth/token`;
    const headers = {
      'Authorization': 'Basic ' + btoa(`${CONFIG.integratorKey}:${CONFIG.clientSecret}`),
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token,
    }).toString();
    const res = await fetch(proxyUrl(url), { method: 'POST', headers, body });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Token refresh failed (${res.status}): ${t}`);
    }
    return res.json();
  }

  async function fetchUserInfo(access_token) {
    const url = `${CONFIG.authServer}/oauth/userinfo`;
    const res = await fetch(proxyUrl(url), {
      method: 'GET',
      headers: { Authorization: `Bearer ${access_token}` },
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`UserInfo failed (${res.status}): ${t}`);
    }
    return res.json();
  }

  const app = Vue.createApp({
    data() {
      return {
        loading: false,
        error: '',
        isAuthenticated: false,
        user: null,
        accounts: [],
        selectedAccountId: '',
        expiresIn: '',
        needsReauth: false,
        tasks: [],
        // Hover preview for signing URL
        tooltipTaskId: '',
        tooltipVisible: false,
        tooltipTimer: null,
        // Employee view vs. signer-facing Customer Portal view
        activeView: 'employee',
        // Which Customer Portal cards are expanded
        expandedCards: {},
        // Inline eSign iframe state
        esignIframeUrl: '',
        esignLoading: false,
        // Tracks which notary tasks we've already tried to auto-open in a
        // new tab, keyed by envelopeId, so we only attempt it once per task.
        notaryAutoOpenAttempted: {},
        // Combined RON envelope: documents available to attach onto the RON
        // template, and which ones the employee has checked for the next send.
        availableCombinedTemplates: [],
        selectedCombinedTemplateIds: [],
        showCombinedPicker: false,
        // Ad hoc RON envelope: a one-off uploaded document sent to a
        // recipient typed in at send time, rather than the demo's
        // preconfigured signer.
        showAdhocPicker: false,
        adhocFile: null,
        adhocRecipientName: '',
        adhocRecipientEmail: '',
      };
    },
    computed: {
      selectedAccount() {
        return this.accounts.find(a => a.account_id === this.selectedAccountId);
      },
      templateConfigured() {
        const c = CONFIG;
        return !!(c.templateId && c.signerEmail && c.signerName);
      },
      canCreateEnvelope() {
        return this.templateConfigured && !!this.selectedAccountId && (!this.expiresIn || !this.expiresIn.toLowerCase().includes('expired'));
      },
      canCreateStandardEnvelope() {
        const c = CONFIG;
        return !!(this.selectedAccountId && c.signerEmail && c.signerName) && (!this.expiresIn || !this.expiresIn.toLowerCase().includes('expired'));
      },
      canCreateCombinedEnvelope() {
        const c = CONFIG;
        return !!(this.selectedAccountId && this.selectedCombinedTemplateIds.length && c.signerEmail && c.signerName) && (!this.expiresIn || !this.expiresIn.toLowerCase().includes('expired'));
      },
      canCreateAdhocEnvelope() {
        return !!(this.selectedAccountId && CONFIG.templateId && this.adhocFile && this.adhocRecipientName && this.adhocRecipientEmail)
          && (!this.expiresIn || !this.expiresIn.toLowerCase().includes('expired'));
      },
      // Surfaced next to the disabled "Create Envelope & Launch Session"
      // button so it's obvious which requirement isn't met yet, rather than
      // just a grayed-out button with no explanation.
      adhocMissingFields() {
        const missing = [];
        if (!this.selectedAccountId) missing.push('an account selected');
        if (!CONFIG.templateId) missing.push('templateId set in config.js');
        if (!this.adhocRecipientName) missing.push('recipient name');
        if (!this.adhocRecipientEmail) missing.push('recipient email');
        if (!this.adhocFile) missing.push('a document');
        if (this.expiresIn && this.expiresIn.toLowerCase().includes('expired')) missing.push('a fresh login (token expired)');
        return missing;
      },
      // Customer Portal: the signer's current eSign (standard) document task, if any
      esignTask() {
        return this.tasks.find(t => t.kind === 'standard') || null;
      },
      // Customer Portal: the signer's current Notary document task, if any
      notaryTask() {
        return this.tasks.find(t => t.kind === 'notary') || null;
      },
      // Customer Portal: the single combined RON envelope task, if that
      // sending option was used instead of the separate standard/notary flow
      combinedTask() {
        return this.tasks.find(t => t.kind === 'combined') || null;
      },
      // Sequencing: the notary/lien-transfer step (and anything after it)
      // only unlocks once the signer has finished the eSign step.
      esignCompleted() {
        return !!(this.esignTask && this.esignTask.status === 'completed');
      },
      // Exposed to the template since CONFIG itself isn't reactive/reachable there
      signerName() {
        return CONFIG.signerName || 'there';
      },
    },
    methods: {
      // API bases: eSignature v2.1 and Notary REST v1.0
      getApiBases(acct) {
        const bu = (acct?.base_uri || '').replace(/\/$/, '');
        const esignV21 = bu.endsWith('/restapi') ? `${bu}/v2.1` : `${bu}/restapi/v2.1`;
        const isDemo = (CONFIG.authServer || '').includes('-d');
        const notaryRestV1 = `${isDemo ? 'https://notary-d.docusign.net' : 'https://notary.docusign.net'}/restapi/v1.0`;
        return { esignV21, notaryRestV1 };
      },
      generateState() {
        const a = new Uint8Array(16);
        crypto.getRandomValues(a);
        return Array.from(a).map(b => b.toString(16).padStart(2, '0')).join('');
      },
      computeExpiresInLabel(expires_at) {
        if (!expires_at) return '';
        const diff = expires_at - Date.now();
        if (diff <= 0) return 'Access token expired';
        const m = Math.floor(diff / 60000);
        if (m < 1) return 'Access token expires in <1m';
        const h = Math.floor(m / 60);
        const mm = m % 60;
        return 'Access token expires in ' + [h ? `${h}h` : '', mm ? `${mm}m` : ''].filter(Boolean).join(' ');
      },
      async handleAuthRedirectIfPresent() {
        const params = new URLSearchParams(window.location.search);
        const code = params.get('code');
        const state = params.get('state');
        const err = params.get('error');
        if (err) {
          this.error = `Auth error: ${params.get('error_description') || err}`;
          replaceUrlWithRedirect();
          return;
        }
        if (!code) return;

        const expected = sessionStorage.getItem(OAUTH_STATE_KEY);
        sessionStorage.removeItem(OAUTH_STATE_KEY);
        if (expected && state !== expected) {
          this.error = 'State mismatch. Please try logging in again.';
          replaceUrlWithRedirect();
          return;
        }
        try {
          this.loading = true;
          const token = await exchangeCodeForToken(code);
          const expires_at = Date.now() + (token.expires_in || 0) * 1000;

          const userInfo = await fetchUserInfo(token.access_token);
          const accounts = (userInfo.accounts || []).map(a => ({
            account_id: a.account_id,
            account_name: a.account_name,
            base_uri: a.base_uri,
          })).sort((a, b) => a.account_name.localeCompare(b.account_name));

          let selectedAccountId = '';
          if (accounts.length === 1) {
            selectedAccountId = accounts[0].account_id;
          }

          const session = {
            access_token: token.access_token,
            refresh_token: token.refresh_token,
            expires_at,
            user: { name: userInfo.name, email: userInfo.email },
            accounts,
            accountId: selectedAccountId,
          };
          saveSession(session);

          this.isAuthenticated = true;
          this.user = session.user;
          this.accounts = accounts;
          this.selectedAccountId = selectedAccountId;
          this.updateExpiresIn();
          this.needsReauth = false;
        } catch (e) {
          this.error = e.message || String(e);
        } finally {
          this.loading = false;
          replaceUrlWithRedirect();
        }
      },

      async initFromStorage() {
        const s = loadSession();
        if (!s) return;
        this.isAuthenticated = true;
        this.user = s.user;
        this.accounts = (s.accounts || []).slice().sort((a, b) => a.account_name.localeCompare(b.account_name));
        // Guard against malformed entries (e.g. from an older schema) so a
        // single bad row in storage can't break every render.
        this.tasks = (Array.isArray(s.tasks) ? s.tasks : []).filter(
          t => t && typeof t.id === 'string' && (t.kind === 'standard' || t.kind === 'notary' || t.kind === 'combined')
        );
        const storedId = s.accountId;
        const validStored = this.accounts.some(a => a.account_id === storedId);
        if (validStored) {
          this.selectedAccountId = storedId;
        } else if (this.accounts.length === 1) {
          this.selectedAccountId = this.accounts[0].account_id;
          saveSession({ ...s, accountId: this.selectedAccountId });
        } else {
          this.selectedAccountId = '';
        }
        this.updateExpiresIn();
        this.needsReauth = false;
      },

      login() {
        this.error = '';
        this.needsReauth = false;
        // Generate state and build auth URL
        const state = this.generateState();
        sessionStorage.setItem(OAUTH_STATE_KEY, state);
        const params = new URLSearchParams({
          response_type: 'code',
          scope: CONFIG.scopes.join(' '),
          client_id: CONFIG.integratorKey,
          redirect_uri: CONFIG.redirectUri,
          state,
          prompt: 'login',
        });
        const url = `${CONFIG.authServer}/oauth/auth?${params.toString()}`;
        window.location.href = url;
      },

      handleAccountChange() {
        const s = loadSession();
        if (!s) return;
        // Clear tasks on account change (new account context)
        this.tasks = [];
        this.resetPortalState();
        saveSession({ ...s, accountId: this.selectedAccountId, tasks: [] });
      },

      // Shared by refreshNow() (manual) and ensureFreshAccessToken() (silent):
      // does the actual refresh_token grant call and persists the result.
      async performTokenRefresh(refresh_token) {
        const token = await refreshAccessToken(refresh_token);
        const expires_at = Date.now() + (token.expires_in || 0) * 1000;
        const s = loadSession();
        const updated = {
          ...s,
          access_token: token.access_token,
          // DocuSign rotates refresh tokens on each use -- fall back to the
          // old one only if a new one wasn't issued.
          refresh_token: token.refresh_token || refresh_token,
          expires_at,
        };
        saveSession(updated);
        this.updateExpiresIn();
        this.needsReauth = false;
        return updated;
      },

      async refreshNow() {
        try {
          const s = loadSession();
          if (!s || !s.refresh_token) throw new Error('No session or refresh token');
          this.loading = true;
          await this.performTokenRefresh(s.refresh_token);
        } catch (e) {
          this.error = e.message || String(e);
          this.needsReauth = true;
        }
        finally {
          this.loading = false;
        }
      },

      // Silently renews the access token in the background whenever it's
      // close to expiring, so the demo never needs a manual "Refresh now"
      // click or a fresh login just to keep working during normal use.
      // Called both proactively (a timer, see mounted()) and lazily right
      // before every API call (fetchWithAuth) as a belt-and-suspenders check.
      async ensureFreshAccessToken() {
        const REFRESH_THRESHOLD_MS = 5 * 60 * 1000; // renew with 5min left
        const s = loadSession();
        if (!s) throw new Error('Not authenticated');
        if (s.expires_at && (s.expires_at - Date.now()) > REFRESH_THRESHOLD_MS) {
          return s;
        }
        if (!s.refresh_token) {
          this.needsReauth = true;
          throw new Error('Session expired. Please log in again.');
        }
        try {
          return await this.performTokenRefresh(s.refresh_token);
        } catch (e) {
          // The refresh_token itself is only good for so long (DocuSign:
          // ~30 days) -- once that's gone there's no way back without an
          // interactive login.
          this.needsReauth = true;
          throw new Error('Your session could not be renewed automatically. Please log in again.');
        }
      },

      async fetchWithAuth(url, options = {}) {
        const s = await this.ensureFreshAccessToken();
        const headers = { ...(options.headers || {}), Authorization: `Bearer ${s.access_token}` };
        return fetch(proxyUrl(url), { ...options, headers });
      },

      updateExpiresIn() {
        const s = loadSession();
        this.expiresIn = s ? this.computeExpiresInLabel(s.expires_at) : '';
      },

      clearSession() {
        localStorage.removeItem(STORAGE_KEY);
        this.isAuthenticated = false;
        this.user = null;
        this.accounts = [];
        this.selectedAccountId = '';
        this.expiresIn = '';
        this.needsReauth = false;
        this.error = '';
        this.tasks = [];
        this.activeView = 'employee';
        this.resetPortalState();
      },

      resetPortalState() {
        this.expandedCards = {};
        this.esignIframeUrl = '';
        this.esignLoading = false;
        this.notaryAutoOpenAttempted = {};
        this.availableCombinedTemplates = [];
        this.selectedCombinedTemplateIds = [];
        this.showCombinedPicker = false;
        this.showAdhocPicker = false;
        this.adhocFile = null;
        this.adhocRecipientName = '';
        this.adhocRecipientEmail = '';
      },

      async createEnvelopeTask() {
        try {
          this.error = '';
          if (!this.selectedAccountId) throw new Error('Select an account first.');
          if (!this.templateConfigured) throw new Error('Set templateId, signerName, signerEmail in config.js');
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');
          this.loading = true;

          const { esignV21, notaryRestV1 } = this.getApiBases(acct);
          const envelopeId = await this.createEnvelopeFromTemplate(esignV21, this.selectedAccountId, CONFIG.templateId);
          const notaryRecipientId = await this.getNotaryRecipientId(esignV21, this.selectedAccountId, envelopeId);
          const signingUrl = await this.fetchNotarySessionUrl(notaryRestV1, this.selectedAccountId, envelopeId, notaryRecipientId);
          this.addTaskToPortal(envelopeId, signingUrl);
        } catch (e) {
          this.error = e.message || String(e);
        } finally {
          this.loading = false;
        }
      },
      async createEnvelopeFromTemplate(esignV21, accountId, templateId, status = 'sent', recipientOverride = null) {
        const url = `${esignV21}/accounts/${accountId}/envelopes`;
        const body = {
          compositeTemplates: [{
            compositeTemplateId: '1',
            serverTemplates: [{ sequence: '1', templateId }],
            inlineTemplates: [{
              sequence: '2',
              recipients: {
                signers: [{
                  roleName: CONFIG.signerRoleName || 'Signer',
                  name: recipientOverride?.name || CONFIG.signerName,
                  email: recipientOverride?.email || CONFIG.signerEmail,
                  clientUserId: recipientOverride?.clientUserId || CONFIG.signerClientUserId,
                  recipientId: '1',
                }],
              },
            }],
          }],
          status,
        };
        const res = await this.fetchWithAuth(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const text = await res.text();
        if (!res.ok) throw new Error(`Envelope create ${res.status}: ${text}`);
        const json = JSON.parse(text || '{}');
        if (!json.envelopeId) throw new Error('Failed to create envelope');
        return json.envelopeId;
      },
      async getNotaryRecipientId(esignV21, accountId, envelopeId) {
        const url = `${esignV21}/accounts/${accountId}/envelopes/${envelopeId}/recipients`;
        const res = await this.fetchWithAuth(url, { method: 'GET' });
        const text = await res.text();
        if (!res.ok) throw new Error(`Recipients ${res.status}: ${text}`);
        const json = JSON.parse(text || '{}');
        const notaryList = Array.isArray(json.notaries) ? json.notaries : [];
        const notary = notaryList.find(n => ((n.recipientType || n.roleName || '').toLowerCase() === 'notary')) || notaryList[0];
        const id = notary?.recipientIdGuid || notary?.recipientId;
        if (!id) throw new Error('Could not determine notary recipient id');
        return id;
      },
      // The Notary product doesn't necessarily honor the recipientId we
      // request inline (see the NOTARY_HOSTED_SIGNER_ID_INVALID history) --
      // so look up whatever recipientId the envelope actually assigned to the
      // Signer role rather than assuming '1'.
      async getSignerRecipientId(esignV21, accountId, envelopeId) {
        const url = `${esignV21}/accounts/${accountId}/envelopes/${envelopeId}/recipients`;
        const res = await this.fetchWithAuth(url, { method: 'GET' });
        const text = await res.text();
        if (!res.ok) throw new Error(`Recipients ${res.status}: ${text}`);
        const json = JSON.parse(text || '{}');
        const signerList = Array.isArray(json.signers) ? json.signers : [];
        const signer = signerList.find(s => s.roleName === (CONFIG.signerRoleName || 'Signer')) || signerList[0];
        const id = signer?.recipientId;
        if (!id) throw new Error('Could not determine signer recipient id');
        return id;
      },
      async createStandardEnvelopeTask() {
        try {
          this.error = '';
          if (!this.selectedAccountId) throw new Error('Select an account first.');
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');
          this.loading = true;

          const { esignV21 } = this.getApiBases(acct);
          const envelopeId = await this.createEnvelopeFromTemplate(esignV21, this.selectedAccountId, STANDARD_TEMPLATE_ID);
          const signingUrl = await this.fetchRecipientViewUrl(esignV21, this.selectedAccountId, envelopeId);
          this.addTaskToPortal(envelopeId, signingUrl, 'Sign a document (standard)');
        } catch (e) {
          this.error = e.message || String(e);
        } finally {
          this.loading = false;
        }
      },
      async createBothEnvelopesTask() {
        try {
          this.error = '';
          if (!this.selectedAccountId) throw new Error('Select an account first.');
          if (!this.templateConfigured) throw new Error('Set templateId, signerName, signerEmail in config.js');
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');
          this.loading = true;

          const { esignV21, notaryRestV1 } = this.getApiBases(acct);
          // 1) Create Notary envelope and get its signing URL
          const notaryEnvId = await this.createEnvelopeFromTemplate(esignV21, this.selectedAccountId, CONFIG.templateId);
          const notaryRecipientId = await this.getNotaryRecipientId(esignV21, this.selectedAccountId, notaryEnvId);
          const notarySigningUrl = await this.fetchNotarySessionUrl(notaryRestV1, this.selectedAccountId, notaryEnvId, notaryRecipientId);
          this.addTaskToPortal(notaryEnvId, notarySigningUrl);

          // 2) Create Standard envelope as its own independent task (returns to
          // thankyou.html like the standalone "standard" button does). The two
          // tasks live in separate Customer Portal cards now, so we no longer
          // chain the standard envelope's returnUrl into the notary session --
          // that redirect broke when the standard doc is embedded in an iframe,
          // since the notary provider domain refuses to be framed.
          const standardEnvId = await this.createEnvelopeFromTemplate(esignV21, this.selectedAccountId, STANDARD_TEMPLATE_ID);
          const standardSigningUrl = await this.fetchRecipientViewUrl(esignV21, this.selectedAccountId, standardEnvId);
          this.addTaskToPortal(standardEnvId, standardSigningUrl, 'Sign a document (standard)');
        } catch (e) {
          this.error = e.message || String(e);
        } finally {
          this.loading = false;
        }
      },
      // This demo only ever combines two known templates: the RON/notary
      // template (always the base, never an add-on) and the standard
      // refinance-doc template.
      toggleCombinedPicker() {
        this.showCombinedPicker = !this.showCombinedPicker;
        if (this.showCombinedPicker && !this.availableCombinedTemplates.length) {
          this.availableCombinedTemplates = [{ templateId: STANDARD_TEMPLATE_ID, name: 'Sign a document (standard)' }];
        }
      },
      toggleCombinedTemplateSelection(templateId) {
        this.selectedCombinedTemplateIds = this.selectedCombinedTemplateIds.includes(templateId)
          ? this.selectedCombinedTemplateIds.filter(id => id !== templateId)
          : [...this.selectedCombinedTemplateIds, templateId];
      },
      // Pulls one template's document content (base64) and its Signer role's
      // tabs, so they can be appended onto the notary envelope's existing
      // recipient. Keeping the notary template as the sole source of the
      // envelope's recipient is what avoids NOTARY_HOSTED_SIGNER_ID_INVALID --
      // we only ever add documents/tabs to its recipient, never a second one.
      async fetchTemplateDocumentAndTabs(esignV21, accountId, templateId) {
        const docsRes = await this.fetchWithAuth(`${esignV21}/accounts/${accountId}/templates/${templateId}/documents`, { method: 'GET' });
        const docsText = await docsRes.text();
        if (!docsRes.ok) throw new Error(`Template documents ${docsRes.status}: ${docsText}`);
        const docsJson = JSON.parse(docsText || '{}');
        const templateDocuments = Array.isArray(docsJson.templateDocuments) ? docsJson.templateDocuments : [];
        const doc = templateDocuments[0];
        if (!doc) throw new Error(`Template ${templateId} has no documents`);

        const contentRes = await this.fetchWithAuth(`${esignV21}/accounts/${accountId}/templates/${templateId}/documents/${doc.documentId}`, { method: 'GET' });
        if (!contentRes.ok) throw new Error(`Template document content ${contentRes.status}`);
        const blob = await contentRes.blob();
        const documentBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',').pop());
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });

        const recipRes = await this.fetchWithAuth(`${esignV21}/accounts/${accountId}/templates/${templateId}/recipients`, { method: 'GET' });
        const recipText = await recipRes.text();
        if (!recipRes.ok) throw new Error(`Template recipients ${recipRes.status}: ${recipText}`);
        const recipJson = JSON.parse(recipText || '{}');
        const signer = (recipJson.signers || []).find(s => s.roleName === (CONFIG.signerRoleName || 'Signer')) || (recipJson.signers || [])[0];
        let tabs = { signHereTabs: [], initialHereTabs: [], dateSignedTabs: [], textTabs: [], checkboxTabs: [], fullNameTabs: [] };
        if (signer) {
          const tabsRes = await this.fetchWithAuth(`${esignV21}/accounts/${accountId}/templates/${templateId}/recipients/${signer.recipientId}/tabs`, { method: 'GET' });
          const tabsText = await tabsRes.text();
          if (tabsRes.ok) tabs = JSON.parse(tabsText || '{}');
        }
        return { name: doc.name, fileExtension: doc.fileExtension || 'pdf', documentBase64, sourceDocumentId: doc.documentId, tabs };
      },
      // Everything is signed inside one RON session for one recipient. The
      // notary template supplies that recipient (its hostedSigner linkage
      // only works when it's the envelope's sole template -- see the
      // NOTARY_HOSTED_SIGNER_ID_INVALID failures from trying compositeTemplates
      // with a second template). Employee-selected documents are instead
      // appended as plain documents/tabs on that same recipient while the
      // envelope is still a draft, then the envelope is sent as a whole.
      async createCombinedRonEnvelopeTask() {
        try {
          this.error = '';
          if (!this.selectedAccountId) throw new Error('Select an account first.');
          if (!this.selectedCombinedTemplateIds.length) throw new Error('Select at least one document to include.');
          if (!CONFIG.signerEmail || !CONFIG.signerName) throw new Error('Set signerName, signerEmail in config.js');
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');
          this.loading = true;

          const { esignV21, notaryRestV1 } = this.getApiBases(acct);
          // Draft first -- documents/tabs can only be added while the
          // envelope hasn't been sent yet.
          const envelopeId = await this.createEnvelopeFromTemplate(esignV21, this.selectedAccountId, CONFIG.templateId, 'created');

          // documentId '1' is already taken by the notary template's own
          // document; each selected template's document gets the next ID.
          const signerRecipientId = await this.getSignerRecipientId(esignV21, this.selectedAccountId, envelopeId);
          let nextDocumentId = 2;
          for (const templateId of this.selectedCombinedTemplateIds) {
            const { name, fileExtension, documentBase64, tabs } = await this.fetchTemplateDocumentAndTabs(esignV21, this.selectedAccountId, templateId);
            const documentId = String(nextDocumentId++);
            const docRes = await this.fetchWithAuth(`${esignV21}/accounts/${this.selectedAccountId}/envelopes/${envelopeId}/documents`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ documents: [{ documentId, name, fileExtension, documentBase64 }] }),
            });
            if (!docRes.ok) throw new Error(`Add document ${docRes.status}: ${await docRes.text()}`);

            // Remap each tab group's documentId from the source template's
            // own numbering onto the new documentId in this envelope, and
            // attach them to the notary template's actual Signer recipient
            // so everything routes through the one RON session.
            const remappedTabs = {};
            for (const [tabType, tabList] of Object.entries(tabs)) {
              if (!Array.isArray(tabList) || !tabList.length) continue;
              remappedTabs[tabType] = tabList.map(({ tabId, ...t }) => ({ ...t, documentId, recipientId: signerRecipientId }));
            }
            if (Object.keys(remappedTabs).length) {
              const tabsRes = await this.fetchWithAuth(`${esignV21}/accounts/${this.selectedAccountId}/envelopes/${envelopeId}/recipients/${signerRecipientId}/tabs`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(remappedTabs),
              });
              if (!tabsRes.ok) throw new Error(`Add tabs ${tabsRes.status}: ${await tabsRes.text()}`);
            }
          }

          const sendRes = await this.fetchWithAuth(`${esignV21}/accounts/${this.selectedAccountId}/envelopes/${envelopeId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'sent' }),
          });
          if (!sendRes.ok) throw new Error(`Send envelope ${sendRes.status}: ${await sendRes.text()}`);

          const notaryRecipientId = await this.getNotaryRecipientId(esignV21, this.selectedAccountId, envelopeId);
          const notarySigningUrl = await this.fetchNotarySessionUrl(notaryRestV1, this.selectedAccountId, envelopeId, notaryRecipientId);
          this.addTaskToPortal(envelopeId, notarySigningUrl, 'Sign & notarize your documents', { kind: 'combined' });
          this.selectedCombinedTemplateIds = [];
        } catch (e) {
          this.error = e.message || String(e);
        } finally {
          this.loading = false;
        }
      },
      toggleAdhocPicker() {
        this.showAdhocPicker = !this.showAdhocPicker;
      },
      handleAdhocFileChange(event) {
        this.adhocFile = (event.target.files && event.target.files[0]) || null;
      },
      readFileAsDocument(file) {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const documentBase64 = reader.result.split(',').pop();
            const parts = file.name.split('.');
            const fileExtension = parts.length > 1 ? parts.pop() : 'pdf';
            resolve({ name: file.name, fileExtension, documentBase64 });
          };
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      },
      // Ad hoc flow: same draft-then-append pattern as the combined envelope
      // (see createCombinedRonEnvelopeTask above), but the recipient is typed
      // in at send time instead of coming from config.js, and the document
      // comes from a local upload rather than a second template. The RON
      // template's own document still rides along as document '1' since it's
      // what makes the notary/hostedSigner linkage work; the upload is
      // appended as document '2' with a single sign-here tab placed at a
      // fixed spot on page 1, since an arbitrary upload has no known field
      // layout to copy tabs from.
      async createAdhocRonEnvelopeTask() {
        // Opened synchronously, inside the click handler, so the browser
        // still counts it as a direct user gesture -- the several awaited
        // API calls below take long enough that a window.open() after them
        // loses that user-activation window and gets silently blocked. We
        // just redirect this already-open tab once the session URL is ready.
        let sessionWindow = null;
        try {
          this.error = '';
          if (!this.selectedAccountId) throw new Error('Select an account first.');
          if (!CONFIG.templateId) throw new Error('Set templateId in config.js');
          if (!this.adhocFile) throw new Error('Choose a document to upload.');
          if (!this.adhocRecipientName || !this.adhocRecipientEmail) throw new Error("Enter the recipient's name and email.");
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');

          sessionWindow = window.open('', '_blank');
          if (sessionWindow) {
            sessionWindow.document.open();
            sessionWindow.document.write(notaryLoadingPageHtml());
            sessionWindow.document.close();
          }

          this.loading = true;

          const { esignV21, notaryRestV1 } = this.getApiBases(acct);
          const recipientOverride = {
            name: this.adhocRecipientName,
            email: this.adhocRecipientEmail,
            clientUserId: `adhoc-${Date.now()}`,
          };

          // Draft first -- documents/tabs can only be added while the
          // envelope hasn't been sent yet.
          const envelopeId = await this.createEnvelopeFromTemplate(esignV21, this.selectedAccountId, CONFIG.templateId, 'created', recipientOverride);
          const signerRecipientId = await this.getSignerRecipientId(esignV21, this.selectedAccountId, envelopeId);

          const { name, fileExtension, documentBase64 } = await this.readFileAsDocument(this.adhocFile);
          const documentId = '2';
          const docRes = await this.fetchWithAuth(`${esignV21}/accounts/${this.selectedAccountId}/envelopes/${envelopeId}/documents`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ documents: [{ documentId, name, fileExtension, documentBase64 }] }),
          });
          if (!docRes.ok) throw new Error(`Add document ${docRes.status}: ${await docRes.text()}`);

          const tabsRes = await this.fetchWithAuth(`${esignV21}/accounts/${this.selectedAccountId}/envelopes/${envelopeId}/recipients/${signerRecipientId}/tabs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              signHereTabs: [{ documentId, recipientId: signerRecipientId, pageNumber: '1', xPosition: '400', yPosition: '650', tabLabel: 'AdhocSignHere' }],
            }),
          });
          if (!tabsRes.ok) throw new Error(`Add tabs ${tabsRes.status}: ${await tabsRes.text()}`);

          const sendRes = await this.fetchWithAuth(`${esignV21}/accounts/${this.selectedAccountId}/envelopes/${envelopeId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'sent' }),
          });
          if (!sendRes.ok) throw new Error(`Send envelope ${sendRes.status}: ${await sendRes.text()}`);

          const notaryRecipientId = await this.getNotaryRecipientId(esignV21, this.selectedAccountId, envelopeId);
          const notarySigningUrl = await this.fetchNotarySessionUrl(notaryRestV1, this.selectedAccountId, envelopeId, notaryRecipientId);
          this.addTaskToPortal(envelopeId, notarySigningUrl, `Ad hoc: ${name} (${this.adhocRecipientName})`, { kind: 'adhoc' });

          if (sessionWindow && !sessionWindow.closed) {
            sessionWindow.location.href = notarySigningUrl;
          } else {
            // The user closed the placeholder tab, or the initial open was
            // itself blocked -- fall back to a fresh attempt (may be blocked
            // too, but the task list's "Complete Now" link is the guaranteed
            // fallback either way).
            window.open(notarySigningUrl, '_blank', 'noopener');
          }

          this.adhocFile = null;
          this.adhocRecipientName = '';
          this.adhocRecipientEmail = '';
          this.showAdhocPicker = false;
        } catch (e) {
          this.error = e.message || String(e);
          if (sessionWindow && !sessionWindow.closed) {
            try {
              sessionWindow.document.open();
              sessionWindow.document.write(notaryErrorPageHtml(this.error));
              sessionWindow.document.close();
            } catch (_) {}
          }
        } finally {
          this.loading = false;
        }
      },
      async fetchRecipientViewUrl(esignV21, accountId, envelopeId, returnUrlOverride) {
        const url = `${esignV21}/accounts/${accountId}/envelopes/${envelopeId}/views/recipient`;
        const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
        let defaultReturnUrl;
        if (isLocalHost) {
          // Chrome's Private Network Access blocks a public Docusign page
          // from navigating back into a local dev server (localhost /
          // 127.0.0.1) once signing completes, showing a "connection is
          // blocked" error page. Signing itself still succeeds -- we just
          // skip the broken redirect target here. Completion is detected
          // independently via status polling (see pollTaskStatuses), so we
          // don't need the return page for anything functional while
          // running locally.
          defaultReturnUrl = 'about:blank';
        } else {
          // After signing, redirect to a thank-you page, including the
          // envelopeId so the page can mark the task completed in storage.
          const thankUrl = new URL('thankyou.html', window.location.href);
          thankUrl.searchParams.set('envelopeId', envelopeId);
          thankUrl.searchParams.set('type', 'standard');
          defaultReturnUrl = thankUrl.toString();
        }
        const body = {
          returnUrl: returnUrlOverride || defaultReturnUrl,
          authenticationMethod: 'none',
          email: CONFIG.signerEmail,
          userName: CONFIG.signerName,
          clientUserId: CONFIG.signerClientUserId,
        };
        const res = await this.fetchWithAuth(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const text = await res.text();
        if (!res.ok) throw new Error(`Recipient view ${res.status}: ${text}`);
        const json = JSON.parse(text || '{}');
        const link = json.url;
        if (!link) throw new Error('Failed to obtain recipient view URL');
        return link;
      },
      addTaskToPortal(envelopeId, url, title = 'Sign and notarize a document', options = {}) {
        const kind = options.kind || ((title || '').toLowerCase().includes('standard') ? 'standard' : 'notary');
        const task = { id: envelopeId, title, url, type: 'sign', kind, status: 'sent', returnUrlOverride: options.returnUrlOverride };
        this.tasks = [...this.tasks, task];
        const s = loadSession();
        if (s) saveSession({ ...s, tasks: this.tasks });
      },
      async refreshTaskUrl(task) {
        try {
          if (!task || task.kind !== 'standard') return null;
          if (!this.selectedAccountId) throw new Error('Select an account first.');
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');
          const { esignV21 } = this.getApiBases(acct);
          const fresh = await this.fetchRecipientViewUrl(esignV21, this.selectedAccountId, task.id, task.returnUrlOverride);
          // Update in-place and persist immutably for Vue reactivity
          this.tasks = this.tasks.map(t => t.id === task.id ? { ...t, url: fresh } : t);
          const s = loadSession();
          if (s) saveSession({ ...s, tasks: this.tasks });
          return fresh;
        } catch (e) {
          this.error = e.message || String(e);
          return null;
        }
      },
      async fetchNotarySessionUrl(notaryRestV1, accountId, envelopeId, notaryRecipientId) {
        const url = `${notaryRestV1}/accounts/${accountId}/envelopes/${envelopeId}/notaries/${notaryRecipientId}/active_session_links`;
        const res = await this.fetchWithAuth(url, { method: 'GET' });
        const text = await res.text();
        if (!res.ok) throw new Error(`Notary links ${res.status}: ${text}`);
        const json = JSON.parse(text || '{}');
        const signer = Array.isArray(json?.recipients?.signers) ? json.recipients.signers.find(s => typeof s.sessionUrl === 'string' && s.sessionUrl) : null;
        const link = signer?.sessionUrl;
        if (!link) throw new Error('Failed to obtain Notary signing URL');
        return link;
      },

      async openTask(task) {
        if (!task) return;
        try {
          let url = task.url;
          if (task.kind === 'standard') {
            const refreshed = await this.refreshTaskUrl(task);
            if (refreshed) url = refreshed;
          }
          if (url) window.open(url, '_blank', 'noopener');
        } catch (_) {}
      },
      // Hover tooltip controls
      showTaskUrlTooltip(task) {
        if (!task) return;
        if (this.tooltipTimer) clearTimeout(this.tooltipTimer);
        this.tooltipTimer = setTimeout(() => {
          this.tooltipTaskId = task.id;
          this.tooltipVisible = true;
        }, 600);
      },
      hideTaskUrlTooltip() {
        if (this.tooltipTimer) clearTimeout(this.tooltipTimer);
        this.tooltipTimer = null;
        this.tooltipVisible = false;
        this.tooltipTaskId = '';
      },
      removeTask(taskId) {
        if (!taskId) return;
        this.tasks = this.tasks.filter(t => t.id !== taskId);
        const s = loadSession();
        if (s) saveSession({ ...s, tasks: this.tasks });
      },

      // ---- Customer Portal (signer-facing view) ----
      async toggleCard(id) {
        const wasExpanded = !!this.expandedCards[id];
        this.expandedCards = { ...this.expandedCards, [id]: !wasExpanded };
        if (id === 'esign' && !wasExpanded && this.esignTask && this.esignTask.status !== 'completed') {
          await this.loadEsignIframe();
        }
      },
      async loadEsignIframe() {
        if (!this.esignTask) return;
        this.esignLoading = true;
        this.esignIframeUrl = '';
        try {
          const fresh = await this.refreshTaskUrl(this.esignTask);
          this.esignIframeUrl = fresh || this.esignTask.url;
        } finally {
          this.esignLoading = false;
        }
      },

      // ---- Completion status polling ----
      // Browsers block reading a cross-origin iframe's location, so we can't
      // reliably detect completion just by watching the embedded signing
      // iframe navigate to the returnUrl. Instead we poll the envelope's
      // status via the eSignature API, which works the same way for both the
      // embedded eSign iframe and the notary session opened in a new tab.
      async pollTaskStatuses() {
        if (!this.selectedAccountId || !this.tasks.length) return;
        const acct = this.selectedAccount;
        if (!acct?.base_uri) return;
        // Poll every task, not just pending ones -- completed tasks still need
        // a pass to pick up subject/sent/completed metadata for the Document
        // Manager panel the first time they're seen.
        const { esignV21 } = this.getApiBases(acct);
        await Promise.all(this.tasks.map(t => this.checkEnvelopeStatus(esignV21, t)));
      },
      async checkEnvelopeStatus(esignV21, task) {
        try {
          const url = `${esignV21}/accounts/${this.selectedAccountId}/envelopes/${task.id}`;
          const res = await this.fetchWithAuth(url, { method: 'GET' });
          if (!res.ok) return;
          const json = await res.json();
          const status = (json.status || '').toLowerCase();
          const updates = {};
          const justCompleted = status === 'completed' && task.status !== 'completed';
          if (justCompleted) updates.status = 'completed';
          if (json.emailSubject && json.emailSubject !== task.docusignSubject) updates.docusignSubject = json.emailSubject;
          if (json.sentDateTime && json.sentDateTime !== task.sentDateTime) updates.sentDateTime = json.sentDateTime;
          if (json.completedDateTime && json.completedDateTime !== task.completedDateTime) updates.completedDateTime = json.completedDateTime;
          if (Object.keys(updates).length) {
            this.tasks = this.tasks.map(t => t.id === task.id ? { ...t, ...updates } : t);
            const s = loadSession();
            if (s) saveSession({ ...s, tasks: this.tasks });
          }
          // The signer just finished the embedded eSign step -- jump them
          // straight into the notary/RON session in a new tab so they don't
          // have to come back and click "Join Notary Session" themselves.
          if (justCompleted && task.kind === 'standard' && this.activeView === 'customer') {
            this.autoOpenNotarySession();
          }
        } catch (_) {
          // Ignore transient polling errors (e.g. expired token mid-poll); the
          // next tick or the "Refresh now" button will pick it back up.
        }
      },
      // Best-effort: browsers only allow window.open() without being blocked
      // when it's triggered by a direct user gesture. This call happens from
      // a polling callback, so some browsers may silently block it -- that's
      // fine, the notary card's "Join Notary Session" button is still there
      // as a one-click fallback either way.
      autoOpenNotarySession() {
        const notary = this.notaryTask;
        if (!notary || notary.status === 'completed' || !notary.url) return;
        if (this.notaryAutoOpenAttempted[notary.id]) return;
        this.notaryAutoOpenAttempted = { ...this.notaryAutoOpenAttempted, [notary.id]: true };
        window.open(notary.url, '_blank', 'noopener');
      },
      // Deep link into DocuSign's own Agreement Manager (IAM) for a specific
      // envelope. Their web app blocks iframe embedding (X-Frame-Options:
      // sameorigin) so this always opens in a new tab rather than embedding.
      docusignManageUrl(envelopeId) {
        const isDemo = (CONFIG.authServer || '').includes('-d');
        const base = isDemo ? 'https://apps-d.docusign.com' : 'https://apps.docusign.com';
        return `${base}/send/documents/details/${envelopeId}`;
      },
      formatDate(iso) {
        if (!iso) return '—';
        try {
          return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        } catch (_) {
          return iso;
        }
      },
      // Triggers a browser download for one blob response.
      saveBlobAs(blob, filename) {
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
      },
      async downloadSignedDocument(task) {
        if (!task || !this.selectedAccountId) return;
        try {
          this.error = '';
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');
          const { esignV21 } = this.getApiBases(acct);
          const url = `${esignV21}/accounts/${this.selectedAccountId}/envelopes/${task.id}/documents/combined`;
          const res = await this.fetchWithAuth(url, { method: 'GET' });
          if (!res.ok) {
            const t = await res.text().catch(() => '');
            throw new Error(`Document download ${res.status}: ${t}`);
          }
          const blob = await res.blob();
          this.saveBlobAs(blob, `${(task.title || 'document').replace(/[^a-z0-9]+/gi, '-')}-${task.id}.pdf`);
        } catch (e) {
          this.error = e.message || String(e);
        }
      },
      // For the combined RON envelope: download each underlying document
      // (the notary template's own doc plus each attached document) as its
      // own file, instead of one merged PDF -- undoing the combine for
      // whoever needs the separate originals afterward.
      async downloadSignedDocumentsSeparately(task) {
        if (!task || !this.selectedAccountId) return;
        try {
          this.error = '';
          const acct = this.selectedAccount;
          if (!acct?.base_uri) throw new Error('Missing base_uri for selected account');
          const { esignV21 } = this.getApiBases(acct);
          const listUrl = `${esignV21}/accounts/${this.selectedAccountId}/envelopes/${task.id}/documents`;
          const listRes = await this.fetchWithAuth(listUrl, { method: 'GET' });
          const listText = await listRes.text();
          if (!listRes.ok) throw new Error(`Document list ${listRes.status}: ${listText}`);
          const listJson = JSON.parse(listText || '{}');
          const docs = (listJson.envelopeDocuments || []).filter(d => d.documentId !== 'certificate');
          for (const doc of docs) {
            const docRes = await this.fetchWithAuth(`${esignV21}/accounts/${this.selectedAccountId}/envelopes/${task.id}/documents/${doc.documentId}`, { method: 'GET' });
            if (!docRes.ok) throw new Error(`Document download ${docRes.status}`);
            const blob = await docRes.blob();
            const name = (doc.name || `document-${doc.documentId}`).replace(/[^a-z0-9.]+/gi, '-');
            this.saveBlobAs(blob, name.toLowerCase().endsWith('.pdf') ? name : `${name}.pdf`);
          }
        } catch (e) {
          this.error = e.message || String(e);
        }
      },
    },
    watch: {
      activeView(view) {
        if (view === 'customer') this.pollTaskStatuses();
      },
    },
    async mounted() {
      await this.handleAuthRedirectIfPresent();
      await this.initFromStorage();
      if (this.isAuthenticated) this.ensureFreshAccessToken().catch(() => {});
      this._expiryTimer = setInterval(() => {
        this.updateExpiresIn();
        if (this.isAuthenticated) this.ensureFreshAccessToken().catch(() => {});
      }, 60_000);
      this._statusPollTimer = setInterval(() => this.pollTaskStatuses(), 10_000);
      this.pollTaskStatuses();
      this._visibilityHandler = () => {
        if (document.visibilityState === 'visible') this.pollTaskStatuses();
      };
      document.addEventListener('visibilitychange', this._visibilityHandler);
    },
    unmounted() {
      if (this._expiryTimer) clearInterval(this._expiryTimer);
      if (this._statusPollTimer) clearInterval(this._statusPollTimer);
      if (this._visibilityHandler) document.removeEventListener('visibilitychange', this._visibilityHandler);
    },
  });

  // Belt-and-suspenders visibility: if a template/render error slips through
  // (bad data in localStorage, a bug, etc.), the whole app can go blank with
  // nothing but a console error to show for it. This banner lives outside
  // Vue's own render tree so it still shows up even if that render fails,
  // and offers a one-click way to wipe local demo data and recover.
  app.config.errorHandler = (err, instance, info) => {
    console.error('App error:', err, info);
    const banner = document.getElementById('js-error-banner');
    if (banner) {
      banner.style.display = 'block';
      banner.textContent = `Something went wrong (${info}): ${err && err.message ? err.message : String(err)}. Click here to reset this demo's local data and reload.`;
      banner.onclick = () => { localStorage.removeItem(STORAGE_KEY); location.reload(); };
    }
  };

  app.mount('#app');
})();