import { bigint, boolean, integer, jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

// Cuentas de usuario (autenticación propia; ver src/server/auth.ts).
// Las columnas totp_* son del 2FA anterior y ya no se usan.
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // id público del usuario (UUID)
  email: text('email').notNull(),
  displayName: text('display_name'),
  passwordHash: text('password_hash'),
  totpSecret: text('totp_secret'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  totpLastStep: bigint('totp_last_step', { mode: 'number' }),
  createdAt: timestamp('created_at').defaultNow(),
});

// Events table for Candy Salón de Eventos
export const events = pgTable('events', {
  id: text('id').primaryKey(),
  userId: text('user_id'), // users.uid; null only for unassigned legacy records
  title: text('title').notNull(),
  clientName: text('client_name').notNull(),
  clientPhone: text('client_phone'),
  clientEmail: text('client_email'),
  eventType: text('event_type').notNull(),
  eventDate: text('event_date').notNull(), // YYYY-MM-DD
  eventTime: text('event_time'), // HH:mm
  location: text('location'),
  guestCount: integer('guest_count').default(0),
  totalAmount: integer('total_amount').notNull().default(0),
  depositAmount: integer('deposit_amount').notNull().default(0),
  status: text('status').notNull().default('deposit_paid'),
  notes: text('notes'),
  contractedServices: jsonb('contracted_services'),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

// Payments history table
export const payments = pgTable('payments', {
  id: text('id').primaryKey(),
  eventId: text('event_id')
    .references(() => events.id, { onDelete: 'cascade' })
    .notNull(),
  date: text('date').notNull(),
  amount: integer('amount').notNull(),
  method: text('method').notNull(),
  concept: text('concept').notNull(),
  notes: text('notes'),
  receiptNumber: text('receipt_number'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Reminders table
export const reminders = pgTable('reminders', {
  id: text('id').primaryKey(),
  userId: text('user_id'),
  eventId: text('event_id'),
  eventTitle: text('event_title'),
  clientName: text('client_name'),
  clientPhone: text('client_phone'),
  title: text('title').notNull(),
  dueDate: text('due_date').notNull(), // YYYY-MM-DD
  dueTime: text('due_time'),
  category: text('category').notNull().default('cobro_saldo'),
  completed: boolean('completed').notNull().default(false),
  priority: text('priority').notNull().default('medium'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Expenses table for Candy Salón (Flujo de egresos: Personal, Alquiler, Gastos fijos, Suministros, Comida, Bebida)
export const expenses = pgTable('expenses', {
  id: text('id').primaryKey(),
  userId: text('user_id'),
  date: text('date').notNull(), // YYYY-MM-DD
  amount: integer('amount').notNull(),
  category: text('category').notNull(), // pago_personal, alquiler, gastos_fijos, suministros, comida, bebida, etc.
  concept: text('concept').notNull(),
  paymentMethod: text('payment_method').notNull().default('Efectivo'), // Efectivo, Tarjeta, Transferencia
  eventId: text('event_id'),
  eventTitle: text('event_title'),
  supplier: text('supplier'),
  receiptNumber: text('receipt_number'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Relations
export const eventsRelations = relations(events, ({ many }) => ({
  payments: many(payments),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  event: one(events, {
    fields: [payments.eventId],
    references: [events.id],
  }),
}));
