import { createHash } from 'crypto';
import { secrets as S } from './secrets';
// keys are printable ASCII: drop spaces, quotes-free invisible/RTL marks that sneak in when copying on a phone
const list = (v?: string) => (v ?? '').split(',').map((s) => s.replace(/[^\x21-\x7E]/g, '')).filter(Boolean);
// a single value (token / url): printable ASCII only, no surrounding quotes
const clean = (v?: string) => (v ?? '').replace(/[^\x21-\x7E]/g, '').replace(/^["'`]+|["'`]+$/g, '');
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v && Number.isFinite(n) ? n : d;
};

const BOT_TOKEN = clean(process.env.TELEGRAM_BOT_TOKEN || S.TELEGRAM_BOT_TOKEN);

export const env = {
  botToken: BOT_TOKEN,
  // derived from the bot token unless set explicitly, so it is never stored in the repo
  webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || createHash('sha256').update('wh:' + BOT_TOKEN).digest('hex').slice(0, 40),
  adminIds: list(process.env.ADMIN_IDS || '8018088338').map(Number).filter(Number.isFinite),

  redisUrl: clean(process.env.UPSTASH_REDIS_REST_URL || S.UPSTASH_REDIS_REST_URL),
  redisToken: clean(process.env.UPSTASH_REDIS_REST_TOKEN || S.UPSTASH_REDIS_REST_TOKEN),

  geminiKeys: list(process.env.GEMINI_API_KEYS || S.GEMINI_API_KEYS),
  geminiModel: process.env.GEMINI_MODEL ?? '',
  groqKeys: list(process.env.GROQ_API_KEYS || S.GROQ_API_KEYS),
  groqModel: process.env.GROQ_MODEL ?? '',

  // tolerant to small typos in the Vercel variable names
  sambanovaKeys: list(process.env.SAMBANOVA_API_KEYS || process.env.SAMBANOVA_APIKEYS || process.env['SAMBANOVA API KEYS']),
  sambanovaModel: process.env.SAMBANOVA_MODEL ?? '',
  huggingfaceKeys: list(process.env.HUGGINGFACE_API_KEYS || process.env.HUGGINGFACE_APIKEYS || process.env.HF_API_KEYS),
  huggingfaceModel: process.env.HUGGINGFACE_MODEL ?? '',
  cohereKeys: list(process.env.COHERE_API_KEYS || process.env.COHERE_APIKEYS),
  cohereModel: process.env.COHERE_MODEL ?? '',
  cerebrasKeys: list(process.env.CEREBRAS_API_KEYS),
  cerebrasModel: process.env.CEREBRAS_MODEL ?? '',
  openrouterKeys: list(process.env.OPENROUTER_API_KEYS),
  openrouterModel: process.env.OPENROUTER_MODEL ?? '',
  mistralKeys: list(process.env.MISTRAL_API_KEYS),
  mistralModel: process.env.MISTRAL_MODEL ?? '',

  githubToken: clean(process.env.GITHUB_TOKEN || S.GITHUB_TOKEN),
  githubOwner: process.env.GITHUB_OWNER || (process.env.GITHUB_REPOSITORY ?? '').split('/')[0] || S.GITHUB_OWNER,
  githubRepo: process.env.GITHUB_REPO || (process.env.GITHUB_REPOSITORY ?? '').split('/')[1] || S.GITHUB_REPO,
  githubBaseBranch: process.env.GITHUB_BASE_BRANCH ?? 'main',

  forceSubChannel: process.env.FORCE_SUB_CHANNEL ?? '@gnahma',
  cronSecret: process.env.CRON_SECRET ?? '',
  dailyLimit: num(process.env.DAILY_LIMIT, 3),
  // time budget of one generation slice (the platform limit is 300 s)
  sliceMs: num(process.env.SLICE_MS, 165_000),
  maxFixAttempts: num(process.env.MAX_FIX_ATTEMPTS, 4),
};

export const isAdmin = (id: number) => env.adminIds.includes(id);
