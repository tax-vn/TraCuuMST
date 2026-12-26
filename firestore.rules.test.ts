/**
 * Phase 0 Security TDD Specification for TraCuuMST Pro Firestore Rules.
 * Verifies all 12 "Dirty Dozen" adversarial payloads against the hardened rules invariants.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  path: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unverified Email Write',
    path: '/users/user_1',
    operation: 'create',
    auth: { uid: 'user_1', email_verified: false },
    payload: {
      uid: 'user_1',
      displayName: 'Unverified User',
      photoURL: '',
      createdAt: 'SERVER_TIME',
      updatedAt: 'SERVER_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-User Settings Read',
    path: '/users/user_1/settings/default',
    operation: 'get',
    auth: { uid: 'user_2', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Identity Spoofing on MstCache Create',
    path: '/users/user_1/mstCache/0313091206',
    operation: 'create',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      ownerId: 'user_2',
      mst: '0313091206',
      source: 'GDT',
      found: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow Field Injection (isAdmin: true)',
    path: '/users/user_1/settings/default',
    operation: 'create',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      ownerId: 'user_1',
      workerUrl: 'https://tracuumst.workers.dev',
      demoMode: false,
      provider: 'hybrid',
      captchaSolverMode: 'local_first',
      cacheDays: 7,
      suggestLeadingZero: true,
      gdtConcurrency: 1,
      gdtDelayMs: 2500,
      vietqrConcurrency: 2,
      vietqrDelayMs: 600,
      isAdmin: true,
      createdAt: 'SERVER_TIME',
      updatedAt: 'SERVER_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Path ID Poisoning (oversized/illegal characters)',
    path: `/users/user_1/mstCache/${'a'.repeat(140)}`,
    operation: 'create',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      ownerId: 'user_1',
      mst: '0313091206',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Client-Forged Timestamp on Session Create',
    path: '/users/user_1/sessions/sess_1',
    operation: 'create',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      ownerId: 'user_1',
      title: 'Bang ke thang 12',
      fileName: 'hoadon.xlsx',
      provider: 'hybrid',
      status: 'saved',
      totalRows: 10,
      activeCount: 10,
      highRiskCount: 0,
      suspendedCount: 0,
      unverifiedCount: 0,
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Immutable Field Tampering (ownerId/createdAt)',
    path: '/users/user_1/mstCache/0313091206',
    operation: 'update',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      ownerId: 'user_999',
      createdAt: 'SERVER_TIME',
      updatedAt: 'SERVER_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Orphaned Session Row Write (Missing Parent Session)',
    path: '/users/user_1/sessions/nonexistent_session/rows/row_1',
    operation: 'create',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      ownerId: 'user_1',
      sessionId: 'nonexistent_session',
      rowIndex: 1,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Value Poisoning on Settings Update (Oversized workerUrl & Invalid Provider)',
    path: '/users/user_1/settings/default',
    operation: 'update',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      workerUrl: `https://${'x'.repeat(350)}.workers.dev`,
      provider: 'hacked_provider',
      updatedAt: 'SERVER_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Terminal State Bypass (Updating Archived Session)',
    path: '/users/user_1/sessions/archived_session',
    operation: 'update',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      title: 'Modified after archive',
      updatedAt: 'SERVER_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Cross-Session Row Injection (sessionId mismatch)',
    path: '/users/user_1/sessions/sess_1/rows/row_1',
    operation: 'create',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      ownerId: 'user_1',
      sessionId: 'sess_2',
      rowIndex: 1,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Cross-User List Scraping on Sessions',
    path: '/users/user_1/sessions',
    operation: 'list',
    auth: { uid: 'user_2', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 13,
    name: 'Unauthenticated Write to Public MST Directory',
    path: '/publicMstDirectory/0313091206',
    operation: 'create',
    auth: null,
    payload: {
      mst: '0313091206',
      source: 'GDT',
      found: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 14,
    name: 'Demo Source / PII Shadow Field Injection into Public MST Directory',
    path: '/publicMstDirectory/0313091206',
    operation: 'create',
    auth: { uid: 'user_1', email_verified: true },
    payload: {
      mst: '0313091206',
      source: 'DEMO',
      found: true,
      email: 'leak@company.vn',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 15,
    name: 'Non-Admin Delete on Public MST Directory',
    path: '/publicMstDirectory/0313091206',
    operation: 'delete',
    auth: { uid: 'user_2', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];

