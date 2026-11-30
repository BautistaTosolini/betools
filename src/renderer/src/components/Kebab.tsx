import { useEffect, useRef, useState, type ReactNode } from "react";

export interface KebabItem {
  label: string;
  onClick(): void;
  danger?: boolean;
  // Título de un grupo de ítems (no se puede elegir).
  heading?: boolean;
}

// Menú ⋮ de las tarjetas. Si recibe `children`, muestra ese contenido en vez de una lista.
export function Kebab({
  items,
  children,
  title = "More actions",
  label,
  btnClass,
}: {
  items?: KebabItem[];
  children?: ReactNode;
  title?: string;
  // Si viene, el botón muestra este contenido en vez de ⋮.
  label?: ReactNode;
  // Clase del botón cuando tiene label (por defecto, btn-sm).
  btnClass?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (
        e instanceof KeyboardEvent
          ? e.key === "Escape"
          : !ref.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div className="kebab" ref={ref}>
      <button
        className={label ? (btnClass ?? "btn-sm") + (open ? " open" : "") : "icon-btn kebab-btn"}
        title={title}
        onClick={() => setOpen((v) => !v)}
      >
        {label ?? "⋮"}
      </button>
      {open && (
        <div className="menu">
          {children ??
            items?.map((it, i) =>
              it.heading ? (
                <div key={i} className="menu-heading">
                  {it.label}
                </div>
              ) : (
                <button
                  key={i}
                  className={`menu-item ${it.danger ? "danger" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    it.onClick();
                  }}
                >
                  {it.label}
                </button>
              ),
            )}
        </div>
      )}
    </div>
  );
}
