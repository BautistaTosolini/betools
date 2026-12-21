// Audio worklet: passes the microphone samples (already at the context's 16 kHz) to the page in 100 ms blocks.
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, ctor: unknown): void

const BLOCK = 1600

class PcmTap extends AudioWorkletProcessor {
  private buf = new Float32Array(BLOCK)
  private n = 0
  process(inputs: Float32Array[][]): boolean {
    const ch = inputs[0]?.[0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i]
      if (this.n === BLOCK) {
        this.port.postMessage(this.buf)
        this.buf = new Float32Array(BLOCK)
        this.n = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-tap', PcmTap)
