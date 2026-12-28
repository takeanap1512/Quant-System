'use client';

import { useEffect, useId, useRef } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'accent';
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * Accessible native modal confirmation dialog using <dialog>.showModal().
 * Uses closedby="any" with a pointer-coordinate light-dismiss fallback for browsers without closedBy.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    const handleClose = () => {
      const value = dialog.returnValue;
      dialog.returnValue = '';
      if (value === 'confirm') {
        onConfirm();
      } else {
        onClose();
      }
    };

    dialog.addEventListener('close', handleClose);

    if ('closedBy' in HTMLDialogElement.prototype) {
      return () => dialog.removeEventListener('close', handleClose);
    }

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [onClose, onConfirm]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="dialog-panel"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <h1 id={titleId} className="text-lg font-medium leading-snug text-text">
        {title}
      </h1>
      <p id={descId} className="mt-2 text-sm text-secondary">
        {description}
      </p>
      <form method="dialog" className="mt-6 flex items-center justify-end gap-2">
        <button type="submit" value="cancel" autoFocus className="btn">
          {cancelLabel}
        </button>
        <button
          type="submit"
          value="confirm"
          disabled={busy}
          className={`btn ${tone === 'danger' ? 'btn-down' : 'btn-accent'}`}
        >
          {confirmLabel}
        </button>
      </form>
    </dialog>
  );
}
