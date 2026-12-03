# Earn Pe

Standalone mini app with Express and MongoDB. The Telegram bot runtime, webhook and bot-token configuration have been removed. Existing database records and HTML pages are preserved.

## Configuration
Set the variables in `.env.example` in Render or Vercel. Run `npm install` and `npm start`. The health endpoint is `/health`.

## Safety and migration
Real-money rewards and payouts remain disabled in this branch until independent authenticated user sessions and atomic accounting are implemented and tested. Existing forced-channel restrictions fail closed; channel-based verification, bot notifications and broadcast no longer operate. The old bot-created user records are retained; independent user onboarding is not implemented here. The existing frontend must be checked for completeness and compatibility before production deployment.

Earlier commits contained credentials. Rotate any exposed credentials in their respective services. Deleting configuration from the current branch does not remove credentials from Git history or hosting environment variables.
