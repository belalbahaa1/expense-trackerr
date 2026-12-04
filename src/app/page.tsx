'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  Camera,
  Mic,
  MicOff,
  PieChart,
  Plus,
  Receipt,
  Send,
  Settings,
  Sparkles,
  Trash2,
  TrendingDown,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AssistantResponse,
  ChatMessage,
  Expense,
  ExpenseCategory,
  FixedExpense,
} from '@/types/budget';

const STORAGE_KEY = 'masareef_ai_state_v1';

const DEFAULT_SALARY = 15000;

const DEFAULT_FIXED_EXPENSES: FixedExpense[] = [
  { id: '1', title: 'إيجار', amount: 4000 },
  { id: '2', title: 'إنترنت وفواتير', amount: 1000 },
];

const WELCOME_MESSAGE_TEXT =
  'أهلاً بك! أنا محاسبك الشخصي. قولي صرفت كام بالكتابة أو الصوت، أو صوّر أي فاتورة، وهظبطلك ميزانيتك الأسبوعية أول بأول.';

const DEFAULT_MESSAGES: ChatMessage[] = [
  {
    id: 'welcome-1',
    role: 'assistant',
    text: WELCOME_MESSAGE_TEXT,
    timestamp: '',
  },
];

const QUICK_PROMPTS = [
  'اشتريت ساندوتش شاورما بـ 150 جنيه',
  'أكتر حاجة صرفت عليها الأسبوع ده إيه؟',
  'أقدر أحوش كام الشهر ده؟',
] as const;

const CATEGORY_COLORS: Record<ExpenseCategory, string> = {
  'أكل وشرب': 'bg-amber-500',
  'مواصلات': 'bg-sky-500',
  'فواتير والتزامات': 'bg-rose-500',
  'تسوق': 'bg-purple-500',
  'ترفيه': 'bg-pink-500',
  'صحة': 'bg-emerald-500',
  'أخرى': 'bg-slate-500',
};

interface PersistedBudgetState {
  salary: number;
  fixedExpenses: FixedExpense[];
  expenses: Expense[];
  messages: ChatMessage[];
}

interface AttachedImage {
  base64: string;
  mimeType: string;
  previewUrl: string;
}

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

interface WindowWithSpeechRecognition extends Window {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 2,
  }).format(value);
}

function formatShortArabicDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat('ar-EG', {
    day: 'numeric',
    month: 'short',
  }).format(parsed);
}

async function compressImageToJpeg(
  file: File,
  maxDimension = 1200,
  quality = 0.75
): Promise<AttachedImage> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          const ratio = Math.min(maxDimension / width, maxDimension / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const context = canvas.getContext('2d');
        if (!context) {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('تعذر تجهيز الصورة للمعالجة.'));
          return;
        }

        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        context.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const commaIndex = dataUrl.indexOf(',');
        const base64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;

        URL.revokeObjectURL(objectUrl);
        resolve({
          base64,
          mimeType: 'image/jpeg',
          previewUrl: dataUrl,
        });
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('تعذر قراءة ملف الصورة المختار.'));
    };

    img.src = objectUrl;
  });
}

export default function HomePage() {
  const [salary, setSalary] = useState<number>(DEFAULT_SALARY);
  const [fixedExpenses, setFixedExpenses] = useState<FixedExpense[]>(
    DEFAULT_FIXED_EXPENSES
  );
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>(DEFAULT_MESSAGES);
  const [isHydrated, setIsHydrated] = useState<boolean>(false);
  const [referenceNow, setReferenceNow] = useState<number>(0);

  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [newFixedTitle, setNewFixedTitle] = useState<string>('');
  const [newFixedAmount, setNewFixedAmount] = useState<string>('');

  const [inputText, setInputText] = useState<string>('');
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isRecording, setIsRecording] = useState<boolean>(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const sendMessageRef = useRef<
    ((text: string, source?: 'text' | 'voice' | 'receipt') => Promise<void>) | null
  >(null);

  // Hydrate persisted state from localStorage safely on client mount
  useEffect(() => {
    const nowIso = new Date().toISOString();
    const nowTimestamp = Date.now();
    let restoredState: Partial<PersistedBudgetState> | null = null;

    try {
      const savedRaw = window.localStorage.getItem(STORAGE_KEY);
      if (savedRaw) {
        const parsed = JSON.parse(savedRaw) as Partial<PersistedBudgetState>;
        if (parsed && typeof parsed === 'object') {
          restoredState = parsed;
        }
      }
    } catch {
      // Ignore malformed localStorage data and keep defaults
    }

    const frameId = window.requestAnimationFrame(() => {
      if (restoredState) {
        if (
          typeof restoredState.salary === 'number' &&
          Number.isFinite(restoredState.salary) &&
          restoredState.salary >= 0
        ) {
          setSalary(restoredState.salary);
        }
        if (Array.isArray(restoredState.fixedExpenses)) {
          setFixedExpenses(restoredState.fixedExpenses);
        }
        if (Array.isArray(restoredState.expenses)) {
          setExpenses(restoredState.expenses);
        }
        if (
          Array.isArray(restoredState.messages) &&
          restoredState.messages.length > 0
        ) {
          setMessages(restoredState.messages);
        } else {
          setMessages([
            {
              id: 'welcome-1',
              role: 'assistant',
              text: WELCOME_MESSAGE_TEXT,
              timestamp: nowIso,
            },
          ]);
        }
      } else {
        setMessages([
          {
            id: 'welcome-1',
            role: 'assistant',
            text: WELCOME_MESSAGE_TEXT,
            timestamp: nowIso,
          },
        ]);
      }

      setReferenceNow(nowTimestamp);
      setIsHydrated(true);
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, []);

  // Persist to localStorage ONLY after initial hydration finishes
  useEffect(() => {
    if (!isHydrated) return;

    const payload: PersistedBudgetState = {
      salary,
      fixedExpenses,
      expenses,
      messages,
    };

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors gracefully
    }
  }, [salary, fixedExpenses, expenses, messages, isHydrated]);

  // Auto-scroll chat to bottom on new messages or loading state
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  // Cleanup active speech recognition on unmount
  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
    };
  }, []);

  // Budget Calculations
  const {
    totalFixed,
    totalVariable,
    remainingMonth,
    weeklyLimit,
    spentThisWeek,
    weeklyRemaining,
    byCategory,
  } = useMemo(() => {
    const fixedSum = fixedExpenses.reduce(
      (sum, item) => sum + (Number.isFinite(item.amount) ? item.amount : 0),
      0
    );
    const variableSum = expenses.reduce(
      (sum, item) => sum + (Number.isFinite(item.amount) ? item.amount : 0),
      0
    );
    const disposable = Math.max(salary - fixedSum, 0);
    const monthRem = disposable - variableSum;
    const weekLim = disposable / 4;

    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const cutoff = referenceNow > 0 ? referenceNow - sevenDaysMs : 0;

    const weekSpent =
      referenceNow > 0
        ? expenses.reduce((sum, item) => {
            const itemTime = new Date(item.date).getTime();
            if (!Number.isNaN(itemTime) && itemTime >= cutoff) {
              return sum + (Number.isFinite(item.amount) ? item.amount : 0);
            }
            return sum;
          }, 0)
        : 0;

    const weekRem = weekLim - weekSpent;

    const grouped = new Map<ExpenseCategory, number>();
    for (const item of expenses) {
      const prev = grouped.get(item.category) ?? 0;
      grouped.set(item.category, prev + item.amount);
    }

    const sortedCategories = Array.from(grouped.entries())
      .map(([category, total]) => ({ category, total }))
      .sort((a, b) => b.total - a.total);

    return {
      totalFixed: fixedSum,
      totalVariable: variableSum,
      disposableMonthly: disposable,
      remainingMonth: monthRem,
      weeklyLimit: weekLim,
      spentThisWeek: weekSpent,
      weeklyRemaining: weekRem,
      byCategory: sortedCategories,
    };
  }, [salary, fixedExpenses, expenses, referenceNow]);

  const handleAddFixedExpense = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const title = newFixedTitle.trim();
    const amount = Number(newFixedAmount);

    if (!title || !Number.isFinite(amount) || amount <= 0) {
      return;
    }

    setFixedExpenses((prev) => [
      ...prev,
      {
        id: generateId(),
        title,
        amount: Math.round(amount * 100) / 100,
      },
    ]);
    setNewFixedTitle('');
    setNewFixedAmount('');
  };

  const handleDeleteFixedExpense = (id: string) => {
    setFixedExpenses((prev) => prev.filter((item) => item.id !== id));
  };

  const handleDeleteExpense = (id: string) => {
    setExpenses((prev) => prev.filter((item) => item.id !== id));
  };

  const handleClearImage = () => {
    setAttachedImage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleImageSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const compressed = await compressImageToJpeg(file, 1200, 0.75);
      setAttachedImage(compressed);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          text: 'معلش، ما قدرتش أقرأ الصورة دي. جرب تختار صورة واضحة للفاتورة مرة تانية.',
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const sendMessage = useCallback(
    async (
      rawText: string,
      overrideSource?: 'text' | 'voice' | 'receipt'
    ) => {
      if (isLoading) return;

      const trimmedText = rawText.trim();
      const imagePayload = attachedImage;

      if (!trimmedText && !imagePayload) return;

      const effectiveSource: 'text' | 'voice' | 'receipt' = imagePayload
        ? 'receipt'
        : overrideSource ?? 'text';

      const userBubbleText = imagePayload
        ? trimmedText
          ? `📷 ${trimmedText}`
          : '📷 صورة فاتورة'
        : trimmedText;

      const userMessage: ChatMessage = {
        id: generateId(),
        role: 'user',
        text: userBubbleText,
        timestamp: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, userMessage]);
      setInputText('');
      setAttachedImage(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setIsLoading(true);

      try {
        const response = await fetch('/api/assistant', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: trimmedText || undefined,
            imageBase64: imagePayload?.base64,
            imageMimeType: imagePayload?.mimeType,
            budgetContext: {
              salary,
              fixedExpenses,
              expenses,
              weeklyLimit,
              spentThisWeek,
              remainingMonth,
            },
          }),
        });

        const data = (await response.json()) as Partial<AssistantResponse> & {
          error?: string;
        };

        if (!response.ok) {
          throw new Error(
            data.error || 'حصل خطأ أثناء التواصل مع المحاسب الذكي.'
          );
        }

        const nowIso = new Date().toISOString();
        const nowMs = Date.now();

        if (Array.isArray(data.expensesToAdd) && data.expensesToAdd.length > 0) {
          const createdExpenses: Expense[] = data.expensesToAdd.map((item) => ({
            id: generateId(),
            title: item.title,
            amount: item.amount,
            category: item.category,
            date: nowIso,
            source: effectiveSource,
          }));

          setExpenses((prev) => [...createdExpenses, ...prev]);
          setReferenceNow(nowMs);
        }

        const replyText =
          typeof data.reply === 'string' && data.reply.trim()
            ? data.reply.trim()
            : 'تم استلام رسالتك بنجاح.';

        setMessages((prev) => [
          ...prev,
          {
            id: generateId(),
            role: 'assistant',
            text: replyText,
            timestamp: nowIso,
          },
        ]);
      } catch (err) {
        const errorMessage =
          err instanceof Error
            ? err.message
            : 'حصلت مشكلة في الاتصال بالسيرفر. حاول مرة تانية.';

        setMessages((prev) => [
          ...prev,
          {
            id: generateId(),
            role: 'assistant',
            text: errorMessage,
            timestamp: new Date().toISOString(),
          },
        ]);
      } finally {
        setIsLoading(false);
      }
    },
    [
      isLoading,
      attachedImage,
      salary,
      fixedExpenses,
      expenses,
      weeklyLimit,
      spentThisWeek,
      remainingMonth,
    ]
  );

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  const handleFormSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void sendMessage(inputText, 'text');
  };

  const handleToggleVoiceRecording = () => {
    if (isLoading) return;

    if (isRecording) {
      recognitionRef.current?.stop();
      setIsRecording(false);
      return;
    }

    const speechWindow = window as unknown as WindowWithSpeechRecognition;
    const SpeechRecognitionCtor =
      speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;

    if (!SpeechRecognitionCtor) {
      setMessages((prev) => [
        ...prev,
        {
          id: generateId(),
          role: 'assistant',
          text: 'متصفحك الحالي مش بيدعم التسجيل الصوتي. جرب Google Chrome أو Edge أو اكتب المصروف مباشرة.',
          timestamp: new Date().toISOString(),
        },
      ]);
      return;
    }

    try {
      const recognition = new SpeechRecognitionCtor();
      recognition.lang = 'ar-EG';
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        const transcript = event.results?.[0]?.[0]?.transcript?.trim() ?? '';
        setIsRecording(false);
        if (transcript) {
          void sendMessageRef.current?.(transcript, 'voice');
        }
      };

      recognition.onerror = () => {
        setIsRecording(false);
      };

      recognition.onend = () => {
        setIsRecording(false);
      };

      recognitionRef.current = recognition;
      setIsRecording(true);
      recognition.start();
    } catch {
      setIsRecording(false);
    }
  };

  const isOverWeeklyBudget = weeklyRemaining < 0;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Header */}
      <header className="border-b border-slate-800">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-6">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-400">
              <Wallet className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-white sm:text-2xl">
                مصاريفك AI
              </h1>
              <p className="text-xs text-slate-400 sm:text-sm">
                محاسبك الشخصي بالصوت، النص، وتصوير الفواتير
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowSettings((prev) => !prev)}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <Settings className="h-4 w-4 text-emerald-400" />
            <span>ضبط المرتب والمصاريف الثابتة</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        {/* Collapsible Settings Panel */}
        {showSettings && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
            <div className="grid gap-6 lg:grid-cols-12">
              {/* Monthly Salary */}
              <div className="space-y-2 lg:col-span-4">
                <label
                  htmlFor="monthly-salary"
                  className="block text-sm font-semibold text-slate-200"
                >
                  المرتب الشهري (ج.م)
                </label>
                <input
                  id="monthly-salary"
                  type="number"
                  min={0}
                  step="any"
                  value={salary}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    setSalary(Number.isFinite(value) && value >= 0 ? value : 0);
                  }}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-base font-semibold text-white outline-none transition focus:border-emerald-500"
                />
                <p className="text-xs text-slate-400">
                  يتم خصم المصاريف الثابتة وتقسيم الباقي تلقائياً على 4 أسابيع.
                </p>
              </div>

              {/* Fixed Expenses Management */}
              <div className="space-y-3 lg:col-span-8">
                <span className="block text-sm font-semibold text-slate-200">
                  المصاريف الثابتة الشهرية
                </span>

                <form
                  onSubmit={handleAddFixedExpense}
                  className="flex flex-col gap-2.5 sm:flex-row"
                >
                  <input
                    type="text"
                    placeholder="اسم المصروف (مثلاً: إيجار، قسط)"
                    value={newFixedTitle}
                    onChange={(e) => setNewFixedTitle(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-500"
                  />
                  <input
                    type="number"
                    min={1}
                    step="any"
                    placeholder="المبلغ (ج.م)"
                    value={newFixedAmount}
                    onChange={(e) => setNewFixedAmount(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-500 sm:w-36"
                  />
                  <button
                    type="submit"
                    aria-label="إضافة مصروف ثابت"
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    <span>إضافة</span>
                  </button>
                </form>

                {fixedExpenses.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-800 px-4 py-3 text-center text-xs text-slate-400">
                    لا توجد مصاريف ثابتة مسجلة حالياً.
                  </p>
                ) : (
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {fixedExpenses.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5"
                      >
                        <span className="truncate text-sm font-medium text-slate-200">
                          {item.title}
                        </span>
                        <div className="flex shrink-0 items-center gap-3">
                          <span className="text-sm font-semibold text-amber-400">
                            {formatNumber(item.amount)} ج.م
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDeleteFixedExpense(item.id)}
                            aria-label={`حذف ${item.title}`}
                            className="rounded-lg p-1 text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        )}

        {/* 4 KPI Summary Cards */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {/* Card 1: Monthly Salary */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <p className="text-xs font-semibold text-slate-400 sm:text-sm">
              المرتب الشهري
            </p>
            <p className="mt-2 text-lg font-bold text-white sm:text-2xl">
              <span dir="ltr">{formatNumber(salary)}</span>{' '}
              <span className="text-xs font-normal text-slate-400 sm:text-sm">
                ج.م
              </span>
            </p>
          </div>

          {/* Card 2: Fixed Expenses */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <p className="text-xs font-semibold text-slate-400 sm:text-sm">
              المصاريف الثابتة
            </p>
            <p className="mt-2 text-lg font-bold text-amber-400 sm:text-2xl">
              <span dir="ltr">{formatNumber(totalFixed)}</span>{' '}
              <span className="text-xs font-normal text-slate-400 sm:text-sm">
                ج.م
              </span>
            </p>
          </div>

          {/* Card 3: Remaining for Month */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <p className="text-xs font-semibold text-slate-400 sm:text-sm">
              المتبقي للشهر
            </p>
            <p
              className={`mt-2 text-lg font-bold sm:text-2xl ${
                remainingMonth < 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              <span dir="ltr">{formatNumber(remainingMonth)}</span>{' '}
              <span className="text-xs font-normal text-slate-400 sm:text-sm">
                ج.م
              </span>
            </p>
          </div>

          {/* Card 4: Weekly Remaining */}
          <div
            className={`rounded-2xl border p-4 transition ${
              isOverWeeklyBudget
                ? 'border-rose-500/60 bg-rose-950/30'
                : 'border-slate-800 bg-slate-900'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-400 sm:text-sm">
                المتاح للأسبوع ده
              </p>
              {isOverWeeklyBudget && (
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              )}
            </div>
            <p
              className={`mt-2 text-lg font-bold sm:text-2xl ${
                isOverWeeklyBudget ? 'text-rose-400' : 'text-sky-400'
              }`}
            >
              <span dir="ltr">{formatNumber(weeklyRemaining)}</span>
              <span className="mx-1 text-xs font-normal text-slate-400 sm:text-sm">
                /
              </span>
              <span
                dir="ltr"
                className="text-xs font-normal text-slate-400 sm:text-sm"
              >
                {formatNumber(weeklyLimit)}
              </span>{' '}
              <span className="text-xs font-normal text-slate-400 sm:text-sm">
                ج.م
              </span>
            </p>
          </div>
        </section>

        {/* Main 12-Column Grid */}
        <section className="grid gap-6 lg:grid-cols-12">
          {/* AI Chat Column */}
          <div className="flex h-[600px] flex-col rounded-2xl border border-slate-800 bg-slate-900 lg:col-span-7">
            {/* Chat Header */}
            <div className="flex items-center gap-2 border-b border-slate-800 px-5 py-4">
              <Sparkles className="h-5 w-5 text-emerald-400" />
              <h2 className="text-base font-bold text-white">
                تحدّث مع محاسبك الشخصي
              </h2>
            </div>

            {/* Scrollable Messages List */}
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isUser ? 'justify-start' : 'justify-end'}`}
                  >
                    <div
                      className={`max-w-[85%] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                        isUser
                          ? 'rounded-2xl rounded-tr-none bg-emerald-600 text-white'
                          : 'rounded-2xl rounded-tl-none border border-slate-700 bg-slate-800 text-slate-100'
                      }`}
                    >
                      {msg.text}
                    </div>
                  </div>
                );
              })}

              {isLoading && (
                <div className="flex justify-end">
                  <div className="flex items-center gap-2 rounded-2xl rounded-tl-none border border-slate-700 bg-slate-800 px-4 py-3 text-sm text-slate-300">
                    <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                    <span>جاري الحساب وتحليل المصروف...</span>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            {/* Quick Prompt Pills */}
            <div className="flex flex-wrap gap-2 border-t border-slate-800/70 px-4 pt-3 pb-2">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={isLoading}
                  onClick={() => {
                    void sendMessage(prompt, 'text');
                  }}
                  className="rounded-full border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs text-slate-300 transition hover:border-emerald-500/60 hover:bg-slate-800 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>

            {/* Receipt Image Preview Strip */}
            {attachedImage && (
              <div className="mx-4 mb-2 flex items-center justify-between rounded-xl border border-slate-700 bg-slate-950/90 p-2">
                <div className="flex items-center gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={attachedImage.previewUrl}
                    alt="معاينة الفاتورة"
                    className="h-12 w-12 rounded-lg border border-slate-700 object-cover"
                  />
                  <div className="text-xs">
                    <p className="font-semibold text-emerald-400">
                      تم إرفاق صورة الفاتورة
                    </p>
                    <p className="text-slate-400">
                      اضغط إرسال لتحليلها وتسجيل المصروف
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleClearImage}
                  aria-label="إزالة صورة الفاتورة"
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-rose-400 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* Bottom Input Form */}
            <form
              onSubmit={handleFormSubmit}
              className="flex items-center gap-2 border-t border-slate-800 p-4"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleImageSelect}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isLoading}
                title="تصوير أو رفع فاتورة"
                aria-label="تصوير أو رفع فاتورة"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-slate-300 transition hover:border-emerald-500/60 hover:text-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                <Camera className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={handleToggleVoiceRecording}
                disabled={isLoading}
                title={isRecording ? 'إيقاف التسجيل الصوتي' : 'تسجيل صوتي'}
                aria-label={isRecording ? 'إيقاف التسجيل الصوتي' : 'تسجيل صوتي'}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
                  isRecording
                    ? 'animate-pulse border-rose-500 bg-rose-600 text-white'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-emerald-500/60 hover:text-emerald-400'
                }`}
              >
                {isRecording ? (
                  <MicOff className="h-5 w-5" />
                ) : (
                  <Mic className="h-5 w-5" />
                )}
              </button>

              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                disabled={isLoading}
                placeholder={
                  isRecording
                    ? 'بتكلم دلوقتي...'
                    : 'مثلاً: دفعت 150 جنيه شاورما...'
                }
                className="h-11 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-4 text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-500 disabled:opacity-60"
              />

              <button
                type="submit"
                disabled={isLoading || (!inputText.trim() && !attachedImage)}
                aria-label="إرسال"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 cursor-pointer"
              >
                <Send className="h-5 w-5" />
              </button>
            </form>
          </div>

          {/* Analytics & History Sidebar */}
          <div className="flex flex-col gap-6 lg:col-span-5">
            {/* Category Breakdown Card */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <div className="mb-4 flex items-center gap-2">
                <PieChart className="h-5 w-5 text-emerald-400" />
                <h2 className="text-base font-bold text-white">
                  توزيع مصاريفك حسب الفئة
                </h2>
              </div>

              {byCategory.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-400">
                  لسه مفيش مصاريف متسجلة.
                </p>
              ) : (
                <div className="space-y-3.5">
                  {byCategory.map(({ category, total }) => {
                    const percentage =
                      totalVariable > 0
                        ? Math.round((total / totalVariable) * 100)
                        : 0;
                    const barColor =
                      CATEGORY_COLORS[category] ?? CATEGORY_COLORS['أخرى'];

                    return (
                      <div key={category} className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs sm:text-sm">
                          <span className="font-semibold text-slate-200">
                            {category}
                          </span>
                          <span className="text-slate-300">
                            <span dir="ltr" className="font-semibold text-white">
                              {formatNumber(total)}
                            </span>{' '}
                            ج.م{' '}
                            <span className="text-xs text-slate-400">
                              ({percentage}%)
                            </span>
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                            style={{ width: `${percentage}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Expense History Card */}
            <div className="flex flex-1 flex-col rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingDown className="h-5 w-5 text-rose-400" />
                  <h2 className="text-base font-bold text-white">
                    سجل المصاريف ({expenses.length})
                  </h2>
                </div>
                <span className="text-xs font-semibold text-slate-400">
                  الإجمالي:{' '}
                  <span dir="ltr" className="text-slate-200">
                    {formatNumber(totalVariable)}
                  </span>{' '}
                  ج.م
                </span>
              </div>

              {expenses.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center text-slate-400">
                  <Receipt className="h-9 w-9 text-slate-600" />
                  <p className="text-sm">
                    ابعت أول مصروف في الشات وهينزل هنا تلقائياً
                  </p>
                </div>
              ) : (
                <ul className="max-h-[300px] space-y-2.5 overflow-y-auto pl-1">
                  {expenses.map((expense) => {
                    const dotColor =
                      CATEGORY_COLORS[expense.category] ??
                      CATEGORY_COLORS['أخرى'];

                    return (
                      <li
                        key={expense.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-slate-100">
                            {expense.title}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${dotColor}`}
                              />
                              {expense.category}
                            </span>
                            {isHydrated && (
                              <span>{formatShortArabicDate(expense.date)}</span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2.5">
                          <span className="text-sm font-bold text-rose-400">
                            <span dir="ltr">-{formatNumber(expense.amount)}</span>{' '}
                            ج.م
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDeleteExpense(expense.id)}
                            aria-label={`حذف ${expense.title}`}
                            className="rounded-lg p-1 text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
