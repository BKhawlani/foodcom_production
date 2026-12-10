# User management

Use /api/admin/users for search, pagination, creation, inspection and updates. Dedicated activate/deactivate endpoints manage access. Delete is a soft deletion. Deactivation and deletion revoke sessions and pending reset permits. Changing the email revokes sessions.

Use the user role resource to assign or remove one role, the roles endpoint to define custom role permission sets, and user detail to inspect effective permissions. Role mutations, account lifecycle and last-admin checks are serialized. Non-Super Admin users may administer only within the grants they already hold and may not administer Super Admin accounts.

List active sessions by user, revoke one by opaque session record ID, or revoke all. These APIs never return stored token or password hashes. Reset redemption uses its own token rather than an existing session. Last administrator safety protects the role assignment and account state.
