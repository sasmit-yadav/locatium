import { useEffect, useRef } from 'react';

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

export function useDialogFocus(open, initialFocusRef) {
  const dialogRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const previous = document.activeElement;
    const controls = () => [...dialog.querySelectorAll(FOCUSABLE)].filter(
      (element) => element.tabIndex >= 0 && !element.disabled && element.getClientRects().length > 0
    );
    const frame = requestAnimationFrame(() => {
      if (!dialog.contains(document.activeElement)) {
        (initialFocusRef?.current || controls()[0] || dialog).focus();
      }
    });
    function onTab(event) {
      if (event.key !== 'Tab') return;
      const items = controls();
      const first = items[0] || dialog;
      const last = items[items.length - 1] || dialog;
      const active = document.activeElement;
      if (!dialog.contains(active) || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    document.addEventListener('keydown', onTab);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onTab);
      if (previous?.isConnected && (dialog.contains(document.activeElement) || document.activeElement === document.body)) {
        previous.focus();
      }
    };
  }, [open, initialFocusRef]);

  return dialogRef;
}
