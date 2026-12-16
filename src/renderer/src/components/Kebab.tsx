import { Icon } from "./Icon";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useEscapeClose } from "../use-escape-close";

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
  up: preferUp,
}: {
  items?: KebabItem[];
  children?: ReactNode;
  title?: string;
  // Si viene, el botón muestra este contenido en vez de ⋮.
  label?: ReactNode;
  // Clase del botón cuando tiene label (por defecto, btn-sm).
  btnClass?: string;
  // Abrir hacia arriba siempre que entre (botones al pie de la ventana, como los del composer).
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // El menú se ubica en la pantalla (position: fixed) alineado al borde derecho del botón, y se corre para no
  // salirse de la ventana: abierto desde la sidebar no hay lugar a la izquierda, y dentro de una lista con scroll
  // quedaba recortado. Si no entra abajo, se abre hacia arriba o se achica con scroll.
  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const place = () => {
      const btn = ref.current?.querySelector("button")?.getBoundingClientRect();
      const menu = menuRef.current;
      if (!btn || !menu) return;
      const M = 8;
      // Inside the chat the menu is under its CSS zoom: rects are in screen pixels, but sizes and the position set
      // here are multiplied by it. Everything is computed on screen and divided at the end.
      const z = (menu as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
      const w = menu.offsetWidth * z;
      const h = (menu.scrollHeight + menu.offsetHeight - menu.clientHeight) * z;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.max(M, Math.min(btn.right - w, vw - M - w));
      const below = vh - btn.bottom - M;
      const above = btn.top - M;
      const up = preferUp ? h <= above || above > below : h > below && above > below;
      const room = up ? above : below;
      setPos({
        position: "fixed",
        left: left / z,
        right: "auto",
        top: (up ? Math.max(M, btn.top - 2 - Math.min(h, room)) : btn.bottom + 2) / z,
        maxHeight: room / z,
        overflowY: h > room ? "auto" : undefined,
      });
    };
    place();
    // Sigue al botón si la ventana cambia de tamaño o la lista hace scroll.
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  // Esc cierra el menú y no llega a Claude (no lo interrumpe).
  useEscapeClose(open, () => {
    setOpen(false);
    ref.current?.querySelector("button")?.focus();
  });
  // Con el menú ubicado, el foco va a la primera opción: se recorre con las flechas.
  const placed = open && !!pos;
  useEffect(() => {
    if (placed) menuRef.current?.querySelector<HTMLElement>(".menu-item")?.focus();
  }, [placed]);

  return (
    <div className="kebab" ref={ref}>
      <button
        className={label ? (btnClass ?? "btn-sm") + (open ? " open" : "") : "icon-btn kebab-btn"}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {label ?? <Icon name="more" />}
      </button>
      {open && (
        <div
          className="menu"
          ref={menuRef}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            const all = [...menuRef.current!.querySelectorAll<HTMLElement>(".menu-item")];
            if (!all.length) return;
            e.preventDefault();
            const i = all.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1);
            all[(i + all.length) % all.length].focus();
          }}
          style={pos ?? { position: "fixed", left: 0, top: 0, right: "auto", visibility: "hidden" }}>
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
                    // The focus goes back to the button: a dialog opened from here returns it there.
                    ref.current?.querySelector("button")?.focus();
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
