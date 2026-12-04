// Fallback values used when the matching Vercel environment variable is NOT set.
// WARNING: if the repo is public, everything here is public. Rotate these keys after testing.
export const secrets = {
  TELEGRAM_BOT_TOKEN: '',            // from @BotFather

  UPSTASH_REDIS_REST_URL: '',
  UPSTASH_REDIS_REST_TOKEN: '',

  GEMINI_API_KEYS: '',
  GROQ_API_KEYS: '',

  GITHUB_TOKEN: '',                  // ghp_...
  GITHUB_OWNER: 'fayzalsdran7-sudo',                  // your GitHub username
  GITHUB_REPO: 'flutter-builds',                   // your repository name
};
