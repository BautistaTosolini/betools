// The OS notification shown for each session ("Needs your input" / "Done"). Keeping the handle lets
// betools take it back once it no longer applies: when the session is looked at, or its status moves on.
// Without that, desktops that keep a history (KDE Plasma, GNOME) pile up stale entries.
export interface Notice {
  close(): void
  on(event: 'close', listener: () => void): unknown
}

export class NoticeBoard<N extends Notice = Notice> {
  private shown = new Map<string, N>()

  // One notice per session: a new one replaces the previous.
  show(id: string, notice: N): void {
    this.dismiss(id)
    this.shown.set(id, notice)
    // Closed by the user or the desktop: forget it, unless a newer one already took its place.
    notice.on('close', () => {
      if (this.shown.get(id) === notice) this.shown.delete(id)
    })
  }

  dismiss(id: string): void {
    const notice = this.shown.get(id)
    if (!notice) return
    this.shown.delete(id)
    try {
      notice.close()
    } catch {
      // Already gone on the desktop side.
    }
  }

  has(id: string): boolean {
    return this.shown.has(id)
  }
}
