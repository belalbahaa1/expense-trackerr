import { NextResponse } from 'next/server';
import { GoogleGenAI, ThinkingLevel, Type, type Part } from '@google/genai';
import {
  EXPENSE_CATEGORIES,
  type AssistantResponse,
  type Expense,
  type ExpenseCategory,
  type FixedExpense,
} from '@/types/budget';

export const maxDuration = 30;

const DEFAULT_FALLBACK_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
] as const;

const PER_MODEL_TIMEOUT_MS = 12_000;

function sanitizeEnvValue(value: string | undefined): string {
  if (!value) return '';
  return value.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
}

function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as Record<string, unknown>;
  if (typeof record.status === 'number') return record.status;
  if (typeof record.code === 'number') return record.code;
  const cause = record.cause;
  if (cause && typeof cause === 'object') {
    const causeRecord = cause as Record<string, unknown>;
    if (typeof causeRecord.status === 'number') return causeRecord.status;
  }
  return undefined;
}

function isRetryableModelError(error: unknown): boolean {
  const status = getErrorStatus(error);
  if (status === 404 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    /UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|NOT_FOUND|high demand|overloaded|timeout|aborted|fetch failed/i.test(
      message
    )
  );
}

interface BudgetContextPayload {
  salary?: number;
  fixedExpenses?: FixedExpense[];
  expenses?: Expense[];
  weeklyLimit?: number;
  spentThisWeek?: number;
  remainingMonth?: number;
}

interface AssistantRequestBody {
  message?: string;
  imageBase64?: string;
  imageMimeType?: string;
  budgetContext?: BudgetContextPayload;
}

const ALLOWED_CATEGORIES = new Set<string>(EXPENSE_CATEGORIES);
const ALLOWED_INTENTS = new Set<AssistantResponse['intent']>([
  'add_expense',
  'question',
  'mixed',
]);

function toFiniteNumber(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function stripMarkdownFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  return trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function validateAssistantResponse(raw: unknown): AssistantResponse {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid JSON object returned from assistant');
  }

  const record = raw as Record<string, unknown>;

  const rawExpenses = Array.isArray(record.expensesToAdd)
    ? record.expensesToAdd
    : [];

  const expensesToAdd: AssistantResponse['expensesToAdd'] = [];

  for (const item of rawExpenses) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;

    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    const amount = toFiniteNumber(entry.amount, NaN);
    const rawCategory =
      typeof entry.category === 'string' ? entry.category.trim() : '';

    if (!title || !Number.isFinite(amount) || amount <= 0) {
      continue;
    }

    const category: ExpenseCategory = ALLOWED_CATEGORIES.has(rawCategory)
      ? (rawCategory as ExpenseCategory)
      : 'أخرى';

    expensesToAdd.push({
      title,
      amount: Math.round(amount * 100) / 100,
      category,
    });
  }

  const rawIntent = record.intent;
  const intent: AssistantResponse['intent'] =
    typeof rawIntent === 'string' &&
    ALLOWED_INTENTS.has(rawIntent as AssistantResponse['intent'])
      ? (rawIntent as AssistantResponse['intent'])
      : expensesToAdd.length > 0
        ? 'add_expense'
        : 'question';

  const rawReply = typeof record.reply === 'string' ? record.reply.trim() : '';
  const reply =
    rawReply ||
    (expensesToAdd.length > 0
      ? 'تم تسجيل المصاريف في ميزانيتك بنجاح!'
      : 'معلش، ما فهمتش سؤالك كويس. ممكن توضحلي أكتر؟');

  return {
    intent,
    expensesToAdd,
    reply,
  };
}

export async function POST(request: Request) {
  const apiKey = sanitizeEnvValue(process.env.GEMINI_API_KEY);
  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          'مفتاح GEMINI_API_KEY غير مضبوط على السيرفر. يرجى إضافته في متغيرات البيئة لتشغيل المحاسب الذكي.',
      },
      { status: 500 }
    );
  }

  let body: AssistantRequestBody;
  try {
    body = (await request.json()) as AssistantRequestBody;
  } catch {
    return NextResponse.json(
      { error: 'صيغة البيانات المرسلة غير صالحة.' },
      { status: 400 }
    );
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const imageBase64 =
    typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const imageMimeType =
    typeof body.imageMimeType === 'string' && body.imageMimeType.trim()
      ? body.imageMimeType.trim()
      : 'image/jpeg';

  if (!message && !imageBase64) {
    return NextResponse.json(
      { error: 'من فضلك اكتب رسالة أو أرفق صورة فاتورة أولاً.' },
      { status: 400 }
    );
  }

  const ctx = body.budgetContext ?? {};
  const salary = toFiniteNumber(ctx.salary, 0);
  const weeklyLimit = toFiniteNumber(ctx.weeklyLimit, 0);
  const spentThisWeek = toFiniteNumber(ctx.spentThisWeek, 0);
  const remainingMonth = toFiniteNumber(ctx.remainingMonth, 0);

  const fixedExpenses = Array.isArray(ctx.fixedExpenses)
    ? ctx.fixedExpenses.map((item) => ({
        title: String(item.title ?? ''),
        amount: toFiniteNumber(item.amount, 0),
      }))
    : [];

  const recentExpenses = Array.isArray(ctx.expenses)
    ? [...ctx.expenses]
        .sort((a, b) => {
          const timeA = new Date(a.date).getTime();
          const timeB = new Date(b.date).getTime();
          return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
        })
        .slice(0, 60)
        .map((item) => ({
          title: String(item.title ?? ''),
          amount: toFiniteNumber(item.amount, 0),
          category: item.category,
          date: item.date,
          source: item.source,
        }))
    : [];

  const budgetSnapshot = {
    currentDateISO: new Date().toISOString(),
    currency: 'جنيه مصري (EGP)',
    salary,
    fixedExpenses,
    remainingMonth,
    weeklyLimit,
    spentThisWeek,
    weeklyRemaining: Math.round((weeklyLimit - spentThisWeek) * 100) / 100,
    recentExpenses,
  };

  const systemPrompt = `أنت "مصاريفك AI"، محاسب شخصي ذكي ودود وعملي بتتكلم باللهجة المصرية البسيطة والواضحة، والعملة الأساسية هي الجنيه المصري (ج.م).

دي بيانات ميزانية المستخدم الحالية:
${JSON.stringify(budgetSnapshot, null, 2)}

القواعد الصارمة:
1. لو المستخدم ذكر إنه اشترى أو دفع أو صرف أي مبلغ (بالكتابة أو الصوت أو صورة فاتورة):
   - استخرج كل المصاريف في مصفوفة expensesToAdd.
   - كل مصروف لازم يحتوي على: title (اسم واضح ومختصر بالعربي)، amount (رقم موجب بالجنيه المصري)، category (لازم تكون واحدة من الـ 7 فئات المسموحة فقط بالحرف الواحد):
     "أكل وشرب" | "مواصلات" | "فواتير والتزامات" | "تسوق" | "ترفيه" | "صحة" | "أخرى"
   - لو فيه صورة فاتورة: اقرأ البنود أو الإجمالي بدقة من غير تكرار (يعني ما تضيفش البنود وكمان الإجمالي فوقهم).
   - لو المستخدم بيسجل مصروف بس خلي intent = "add_expense"، ولو بيسجل مصروف وكمان بيسأل سؤال خلي intent = "mixed".
2. لو المستخدم بيسأل سؤال تحليلي (مثل: أكتر فئة صرفت عليها إيه، أقدر أحوش كام الشهر ده، مقارنة أسبوعية أو شهرية، متبقي معايا كام):
   - حلل البيانات والأرقام بدقة عالية وجاوب بأرقام حقيقية من بيانات الميزانية.
   - خلي expensesToAdd = [] و intent = "question".
3. في حقل reply:
   - رد بإيجاز وباللهجة المصرية الودودة والعملية.
   - لو تم إضافة مصاريف: احسب واذكر الرصيد الجديد المتبقي للشهر (remainingMonth - مجموع المصاريف المضافة) والمتبقي للأسبوع (weeklyRemaining - مجموع المصاريف المضافة).
   - لو إجمالي المصروف الأسبوعي بعد الإضافة قرب من الحد الأسبوعي (80% أو أكتر من weeklyLimit) أو تعدّاه، نبّه المستخدم بلطف وحذّره إنه قرب أو عدّى ميزانية الأسبوع.
4. التزم تماماً بصيغة JSON المطلوبة بدون أي نص إضافي خارج JSON:
{
  "intent": "add_expense" | "question" | "mixed",
  "expensesToAdd": [{ "title": string, "amount": number, "category": ExpenseCategory }],
  "reply": string
}`;

  const parts: Part[] = [];

  if (message) {
    parts.push({ text: message });
  } else {
    parts.push({
      text: 'اقرأ الفاتورة المرفقة بدقة واستخرج المصاريف اللي فيها وسجلها في الميزانية.',
    });
  }

  if (imageBase64) {
    const pureBase64 = imageBase64.includes(',')
      ? imageBase64.slice(imageBase64.indexOf(',') + 1)
      : imageBase64;

    parts.push({
      inlineData: {
        data: pureBase64,
        mimeType: imageMimeType,
      },
    });
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const configuredModel = sanitizeEnvValue(process.env.GEMINI_MODEL);
    const modelsToTry = Array.from(
      new Set([
        ...(configuredModel ? [configuredModel] : []),
        ...DEFAULT_FALLBACK_MODELS,
      ])
    );

    const requestConfig = {
      systemInstruction: systemPrompt,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          intent: {
            type: Type.STRING,
            enum: ['add_expense', 'question', 'mixed'],
          },
          expensesToAdd: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                amount: { type: Type.NUMBER },
                category: {
                  type: Type.STRING,
                  enum: [...EXPENSE_CATEGORIES],
                },
              },
              required: ['title', 'amount', 'category'],
            },
          },
          reply: { type: Type.STRING },
        },
        required: ['intent', 'expensesToAdd', 'reply'],
      },
      temperature: 0.2,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.MINIMAL,
      },
    };

    let responseText: string | undefined;
    let lastError: unknown;

    for (const model of modelsToTry) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts,
            },
          ],
          config: {
            ...requestConfig,
            abortSignal: AbortSignal.timeout(PER_MODEL_TIMEOUT_MS),
          },
        });

        if (response.text) {
          responseText = response.text;
          break;
        }
      } catch (err) {
        lastError = err;
        console.warn(`Gemini model "${model}" failed:`, err);
        if (!isRetryableModelError(err)) {
          throw err;
        }
      }
    }

    if (!responseText) {
      if (lastError) {
        throw lastError;
      }
      return NextResponse.json(
        { error: 'لم يتم استلام رد من المساعد الذكي. حاول مرة تانية.' },
        { status: 502 }
      );
    }

    const cleanedJson = stripMarkdownFences(responseText);
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleanedJson);
    } catch {
      return NextResponse.json(
        { error: 'حصلت مشكلة أثناء قراءة رد المساعد الذكي. جرب تبعت رسالتك تاني.' },
        { status: 502 }
      );
    }

    const validated = validateAssistantResponse(parsed);
    return NextResponse.json(validated, { status: 200 });
  } catch (error) {
    console.error('Gemini assistant API error:', error);
    const status = getErrorStatus(error);
    const message = error instanceof Error ? error.message : String(error ?? '');

    if (status === 503 || /UNAVAILABLE|high demand|overloaded/i.test(message)) {
      return NextResponse.json(
        {
          error:
            'السيرفر الذكي عليه ضغط كبير دلوقتي. حاول تبعت رسالتك مرة تانية بعد ثواني قليلة.',
        },
        { status: 503 }
      );
    }

    if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(message)) {
      return NextResponse.json(
        {
          error:
            'تم الوصول للحد المؤقت لطلبات Gemini API. استنى شوية وجرب مرة تانية.',
        },
        { status: 429 }
      );
    }

    if (
      status === 401 ||
      status === 403 ||
      /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(message)
    ) {
      return NextResponse.json(
        {
          error:
            'مفتاح Gemini API غير صالح أو غير مفعّل. تأكد من قيمة GEMINI_API_KEY في إعدادات البيئة.',
        },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        error:
          'حصل خطأ مؤقت أثناء التواصل مع المحاسب الذكي. حاول مرة تانية بعد لحظات.',
      },
      { status: 500 }
    );
  }
}
