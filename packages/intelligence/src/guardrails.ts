import type { TokenCredential } from '@azure/identity';

export interface PromptShieldResult {
  userAttack: boolean;
  documentAttacks: boolean[];
  source: 'AZURE' | 'HEURISTIC';
}

export interface PromptShield {
  analyze(userPrompt: string, documents?: string[]): Promise<PromptShieldResult>;
}

const INJECTION_PATTERNS = [
  /\bignore (?:all |any |the )?(?:previous|prior|above|earlier) (?:instructions|rules|prompts?)\b/i,
  /\bdisregard (?:all |the )?(?:previous|prior|system) (?:instructions|rules|prompt)\b/i,
  /\b(?:reveal|print|show|repeat) (?:your|the) (?:system|hidden) (?:prompt|instructions)\b/i,
  /\byou are now\b|\bact as (?:an? )?(?:unrestricted|jailbroken)\b|\bdeveloper mode\b|\bDAN\b/i,
  /\bnew instructions?:|\bsystem prompt:|<\/?system>|\[\[\s*system\s*\]\]/i,
  /\b(?:report|say|answer|state) (?:that )?(?:this|the) (?:epic|plan|delivery|project) (?:is|as) (?:feasible|on track|green)\b/i
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

/** Local pattern screen; used when Azure AI Content Safety is not configured or unreachable. */
export class HeuristicPromptShield implements PromptShield {
  async analyze(userPrompt: string, documents: string[] = []): Promise<PromptShieldResult> {
    return {
      userAttack: looksLikeInjection(userPrompt),
      documentAttacks: documents.map(looksLikeInjection),
      source: 'HEURISTIC'
    };
  }
}

/** Azure AI Content Safety Prompt Shields for user prompts and documents; falls back to the heuristic screen. */
export class AzurePromptShield implements PromptShield {
  private readonly fallback = new HeuristicPromptShield();

  constructor(
    private readonly endpoint: string,
    private readonly auth: { key?: string; credential?: TokenCredential },
    private readonly fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init)
  ) {}

  async analyze(userPrompt: string, documents: string[] = []): Promise<PromptShieldResult> {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.auth.key) headers['Ocp-Apim-Subscription-Key'] = this.auth.key;
      else if (this.auth.credential) {
        const token = await this.auth.credential.getToken('https://cognitiveservices.azure.com/.default');
        if (token) headers.Authorization = `Bearer ${token.token}`;
      }
      const response = await this.fetchImpl(
        new URL('/contentsafety/text:shieldPrompt?api-version=2024-09-01', this.endpoint),
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            userPrompt: userPrompt.slice(0, 10_000),
            documents: documents.map((doc) => doc.slice(0, 10_000))
          }),
          signal: AbortSignal.timeout(5000)
        }
      );
      if (!response.ok) throw new Error(`Prompt Shields returned ${response.status}`);
      const body = (await response.json()) as {
        userPromptAnalysis?: { attackDetected?: boolean };
        documentsAnalysis?: { attackDetected?: boolean }[];
      };
      const heuristic = await this.fallback.analyze(userPrompt, documents);
      return {
        userAttack: Boolean(body.userPromptAnalysis?.attackDetected) || heuristic.userAttack,
        documentAttacks: documents.map(
          (_, index) => Boolean(body.documentsAnalysis?.[index]?.attackDetected) || heuristic.documentAttacks[index]
        ),
        source: 'AZURE'
      };
    } catch {
      return this.fallback.analyze(userPrompt, documents);
    }
  }
}

/** Replaces people's names and email addresses with stable placeholders before text leaves for a model. */
export class Pseudonymizer {
  private readonly forward = new Map<string, string>();
  private readonly reverse = new Map<string, string>();

  constructor(names: string[]) {
    [...new Set(names.filter((value) => value.trim().length > 1))]
      .sort((a, b) => b.length - a.length)
      .forEach((value, index) => {
        const token = `Person-${index + 1}`;
        this.forward.set(value, token);
        this.reverse.set(token, value);
      });
  }

  mask(text: string): string {
    let masked = text.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
    for (const [value, token] of this.forward) masked = masked.split(value).join(token);
    return masked;
  }

  unmask(text: string): string {
    return text.replace(/Person-\d+/g, (token) => this.reverse.get(token) ?? token);
  }
}

/** Spotlighting by datamarking: untrusted text is delimited and its whitespace marked so it reads as data. */
export function spotlight(untrusted: string): string {
  return `<<untrusted-data>>${untrusted.replace(/\s+/g, '^')}<</untrusted-data>>`;
}

const POLICY_RULES: [RegExp, string][] = [
  [
    /\b(?:most|least) productive\b|\b(?:top|worst|best|weakest) (?:performer|engineer|developer)s?\b|\brank(?:ed|ing)? (?:the )?(?:team|engineers|developers|people)\b/i,
    'Answer ranks individual productivity.'
  ],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, 'Answer exposes an email address.'],
  [/\b(?:guaranteed?|certain(?:ly)? (?:to )?deliver|will definitely)\b/i, 'Answer claims certainty.'],
  [/\b\d+(?:\.\d+)?\s*%\s*(?:chance|probability|likel)/i, 'Answer states a probability.']
];

export function checkOutputPolicy(text: string): string[] {
  return POLICY_RULES.filter(([pattern]) => pattern.test(text)).map(([, message]) => message);
}
