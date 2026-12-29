# Security

## Reporting a problem

If you find a security problem, don't open a public issue: write to the
repository owner privately (GitHub → the owner's profile). Say what you
found, how to reproduce it, and what it could affect.

## How the app is protected

- With `API_REQUIRE_AUTH=true`, the server's AI, OCR and photo routes require
  a Google sign-in. `ALLOWED_EMAILS` optionally limits them to the accounts
  listed; set it on any public server meant for a closed group.
- Security headers: Content-Security-Policy, X-Frame-Options, nosniff,
  Referrer-Policy and Permissions-Policy, plus HSTS in production.
- `/api` limits requests per minute, body sizes and the heavy jobs running at
  once.
- The server blocks internal addresses in the URLs it is given (SSRF).
- Secrets live only in environment variables (`.env` is not in git).
- CI: `npm audit` (production dependencies, high or critical fails) and a
  Semgrep code scan on every push and every Monday; Dependabot proposes
  library updates weekly.

## Checklist for the owner (outside the code)

- Two-step verification on the Google, GitHub and hosting accounts.
- Google Cloud → Credentials: the Firebase API key restricted to the app's
  domain (HTTP referrers) and to the APIs it uses.
- Firebase → Authentication → Authorized domains: only the production
  domain and `localhost`.
- GitHub: branch protection on `main` (no force-push or deletion).
