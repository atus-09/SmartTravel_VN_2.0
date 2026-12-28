import { useEffect, useState } from 'react';
import { useAppPreferences } from '../../app/providers/AppPreferences';

/** Shown only when a first load is slow, normally because the server is waking from scale-to-zero. */
export function WakingNotice({ delayMs = 5_000 }: { delayMs?: number }) {
  const { text } = useAppPreferences();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);
  return (
    <div role="status">
      {visible && (
        <p className="m-0 mb-4 rounded-[12px] border border-[var(--color-border)] bg-[var(--status-info-bg)] px-4 py-2.5 text-[14px] text-[var(--status-info-fg)]">
          {text(
            'Máy chủ đang khởi động, có thể mất khoảng một phút. Dữ liệu sẽ tự hiện khi sẵn sàng.',
            'The server is starting, which can take about a minute. Results will appear automatically.',
          )}
        </p>
      )}
    </div>
  );
}
