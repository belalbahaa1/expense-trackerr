export type ExpenseCategory =
  | 'أكل وشرب'
  | 'مواصلات'
  | 'فواتير والتزامات'
  | 'تسوق'
  | 'ترفيه'
  | 'صحة'
  | 'أخرى';

export const EXPENSE_CATEGORIES: readonly ExpenseCategory[] = [
  'أكل وشرب',
  'مواصلات',
  'فواتير والتزامات',
  'تسوق',
  'ترفيه',
  'صحة',
  'أخرى',
] as const;

export interface FixedExpense {
  id: string;
  title: string;
  amount: number;
}

export interface Expense {
  id: string;
  title: string;
  amount: number;
  category: ExpenseCategory;
  date: string;
  source: 'text' | 'voice' | 'receipt';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
}

export interface AssistantResponse {
  intent: 'add_expense' | 'question' | 'mixed';
  expensesToAdd: Array<{
    title: string;
    amount: number;
    category: ExpenseCategory;
  }>;
  reply: string;
}
