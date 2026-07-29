// Simple client-side config for demo purposes only
(function () {
  const CONFIG = {
    // DocuSign App Credentials (Demo Only)
    integratorKey: 'f4ec1781-1dd5-44e6-a503-4f44c3fbf452',
    clientSecret: '301dad48-e6b1-4ede-8679-09dcd2cf1957',

    // Auth server: use demo environment
    authServer: 'https://account-d.docusign.com',

    // https://developers.docusign.com/platform/auth/reference/scopes/
    // Include Notary scopes for Notary REST usage
    scopes: ['signature', 'extended', 'notary_write', 'notary_read', 'organization_read'],

    // CORS gateway prefix to mimic server-side calls
    corsProxy: 'https://holy-flower-6a54.christiangodsey.workers.dev?',

    // Redirect URI must be registered in the DocuSign app
    redirectUri: window.location.origin + window.location.pathname,

    // Demo envelope config (update with your template and recipient)
    // templateId is the RON/notary-enabled template -- it owns the envelope's
    // single Notary recipient. The combined-envelope flow lets the employee
    // pick additional document templates at send time; their PDF content and
    // fields get copied onto this same recipient rather than sourced from a
    // second template (see createCombinedRonEnvelopeTask in app.js).
    templateId: '4b24c622-2ff1-4086-a16c-0054984ad32d',
    signerRoleName: 'Signer',
    signerName: 'Grass Mmondo',
    signerEmail: 'henry.dskba@gmail.com',
    signerClientUserId: '1000', // any stable string to enable embedded signing

  };

  window.DS_CONFIG = CONFIG;
})();