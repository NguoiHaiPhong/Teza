import {
    Bell
} from "lucide-react";

interface SubTabItem {
  id: string;
  label: string;
  icon?: typeof Bell;
  badge?: string | number | null;
  dot?: boolean;
}

export function SubTabBar({
  items,
  activeId,
  onSelect,
}: {
  items: SubTabItem[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div
      className="scrollbar-none sticky top-0 z-10 flex items-center gap-1.5 overflow-x-auto px-5 py-2.5"
      style={{
        background: "var(--bg-panel-solid)",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = activeId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition"
            style={{
              background: active ? "var(--accent-soft)" : "var(--bg-surface)",
              color: active ? "var(--control-active-text)" : "var(--text-secondary)",
              border: active ? "1px solid var(--accent)" : "1px solid var(--border-subtle)",
            }}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== null && item.badge !== "" && (
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                style={{
                  background: active ? "var(--accent)" : "var(--bg-sidebar)",
                  color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                }}
              >
                {item.badge}
              </span>
            )}
            {item.dot && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />}
          </button>
        );
      })}
    </div>
  );
}

export function ToggleRow({
  icon,
  label,
  desc,
  checked,
  onChange,
  action,
  disabled = false,
}: {
  icon: React.ReactNode;
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  action?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className="hover-menu flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 transition">
      <label
        className={`flex min-w-0 flex-1 items-center gap-2.5 ${
          disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
        }`}
      >
        <span className="shrink-0" style={{ color: "var(--accent)" }}>
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium">{label}</div>
          {desc && (
            <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {desc}
            </div>
          )}
        </div>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
        />
      </label>
      {action}
    </div>
  );
}
