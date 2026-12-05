// USR-05: the server's whole password policy (security.py
// validate_new_password, plus the same-as-current check in auth.py), said up
// front. Shared by Profile & Security and the login page's forced-change step
// so the two never disagree.
export const PASSWORD_RULES =
  "At least 12 characters, not your username, and not your current password.";
