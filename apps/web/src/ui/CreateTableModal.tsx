import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { sanitizeInput } from '../lib/security';
import { useFocusTrap } from '../hooks/useFocusTrap';

// Only what the server acts on. Tick size, house fee and a voice switch used to
// be here and did nothing; "Rounds" was sent as the number of seats (issue #40).
export interface CreateTableConfig {
  name: string;
  seats: number;
}

const SEAT_CHOICES = [2, 3, 4, 5, 6, 7, 8];
const DEFAULT_SEATS = 5;

interface CreateTableModalProps {
  onCreate: (config: CreateTableConfig) => Promise<void> | void;
  disabled?: boolean;
  disabledMessage?: string;
}

const initialFormState: CreateTableConfig = { name: '', seats: DEFAULT_SEATS };

export default function CreateTableModal({
  onCreate,
  disabled = false,
  disabledMessage,
}: CreateTableModalProps) {
  const [open, setOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formState, setFormState] = useState(initialFormState);
  const [formMessage, setFormMessage] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const previousActiveElement = useRef<HTMLElement | null>(null);

  useFocusTrap(dialogRef, open);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!isSubmitting) {
          closeModal();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isSubmitting]);

  useEffect(() => {
    if (open) {
      previousActiveElement.current = document.activeElement as HTMLElement;
      setTimeout(() => firstFieldRef.current?.focus(), 0);
    } else {
      previousActiveElement.current?.focus();
    }
  }, [open]);

  const closeModal = () => {
    setOpen(false);
    setFormMessage(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const cleaned: CreateTableConfig = {
      name: sanitizeInput(formState.name.trim()) || 'New table',
      seats: formState.seats,
    };

    try {
      setIsSubmitting(true);
      await onCreate(cleaned);
      setFormMessage('Table created.');
      setFormState(initialFormState);
      setTimeout(() => {
        closeModal();
        setIsSubmitting(false);
      }, 500);
    } catch (error) {
      console.error('Unable to create table', error);
      // The server says what is wrong (name too short, for one); pass it on.
      setFormMessage(error instanceof Error ? error.message : 'We could not create the table. Please try again.');
      setIsSubmitting(false);
    }
  };

  const handleOpen = () => {
    if (disabled) {
      setFormMessage(disabledMessage ?? 'Sign in to launch a table.');
      return;
    }
    setOpen(true);
  };

  return (
    <div className="create-table">
      <button
        type="button"
        className="button button--neutral"
        onClick={handleOpen}
        disabled={disabled}
        aria-disabled={disabled}
        title={disabled ? disabledMessage : undefined}
      >
        ➕ Create Table
      </button>

      {disabled && (
        <p className="inline-notice inline-notice--info" role="note" style={{ marginTop: 8 }}>
          {disabledMessage ?? 'Sign in to launch a table.'}
        </p>
      )}

      {open && (
        <div
          className="modal-overlay"
          role="presentation"
          onClick={() => !isSubmitting && closeModal()}
        >
          <div
            className="modal-content"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-table-title"
            onClick={(event) => event.stopPropagation()}
            ref={dialogRef}
            tabIndex={-1}
          >
            <header className="section-heading" style={{ marginBottom: 16 }}>
              <div>
                <h2 id="create-table-title" style={{ margin: 0 }}>Create a new table</h2>
                <p className="page__subtitle" style={{ fontSize: '0.85rem' }}>
                  For playing with friends. They join from the lobby, and you can fill empty seats with bots.
                </p>
              </div>
              <button
                type="button"
                className="button button--ghost"
                onClick={() => !isSubmitting && closeModal()}
                disabled={isSubmitting}
              >
                ✕
              </button>
            </header>

            <form className="form-grid" onSubmit={handleSubmit}>
              <label htmlFor="table-name">
                Table name
                <input
                  id="table-name"
                  ref={firstFieldRef}
                  type="text"
                  placeholder="Bull vs Bear showdown"
                  value={formState.name}
                  maxLength={40}
                  onChange={(event) => setFormState((prev) => ({ ...prev, name: event.target.value }))}
                  minLength={3}
                  required
                />
              </label>

              <label htmlFor="seat-count">
                Seats, including yours
                <select
                  id="seat-count"
                  value={formState.seats}
                  onChange={(event) => setFormState((prev) => ({ ...prev, seats: Number(event.target.value) }))}
                >
                  {SEAT_CHOICES.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>

              {formMessage && (
                <div
                  className={`inline-notice ${formMessage.includes('created') ? 'inline-notice--success' : 'inline-notice--error'}`}
                  role="status"
                >
                  {formMessage}
                </div>
              )}

              <div className="page__actions" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => closeModal()}
                  disabled={isSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="button button--primary"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? 'Launching…' : 'Launch table'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
