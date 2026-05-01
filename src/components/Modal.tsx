import { useEffect, useRef, useState } from 'react'

export type ModalState =
    | {
          type: 'alert'
          title: string
          message?: string
          confirmLabel?: string
          danger?: boolean
          resolve: (v: void) => void
      }
    | {
          type: 'confirm'
          title: string
          message?: string
          confirmLabel?: string
          cancelLabel?: string
          danger?: boolean
          resolve: (v: boolean) => void
      }
    | {
          type: 'prompt'
          title: string
          message?: string
          defaultValue?: string
          placeholder?: string
          confirmLabel?: string
          cancelLabel?: string
          resolve: (v: string | null) => void
      }

export function Modal({ state }: { state: ModalState }) {
    const inputRef = useRef<HTMLInputElement>(null)
    const [val, setVal] = useState<string>(
        state.type === 'prompt' ? (state.defaultValue ?? '') : '',
    )
    const isDanger = 'danger' in state && !!state.danger

    useEffect(() => {
        if (state.type === 'prompt') {
            // Defer to next frame so the input is mounted before focus.
            requestAnimationFrame(() => {
                inputRef.current?.focus()
                inputRef.current?.select()
            })
        }
    }, [state.type])

    function confirm() {
        if (state.type === 'alert') state.resolve()
        else if (state.type === 'confirm') state.resolve(true)
        else state.resolve(val.trim().length > 0 ? val : null)
    }

    function cancel() {
        if (state.type === 'alert') state.resolve()
        else if (state.type === 'confirm') state.resolve(false)
        else state.resolve(null)
    }

    useEffect(() => {
        function onKey(e: KeyboardEvent) {
            if (e.key === 'Escape') {
                e.preventDefault()
                cancel()
            } else if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                confirm()
            }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [val, state])

    return (
        <div className="modal-backdrop" onMouseDown={cancel}>
            <div className="modal-card" onMouseDown={(e) => e.stopPropagation()}>
                <div className="modal-header">
                    <span
                        className={
                            'modal-header-icon' +
                            (isDanger ? ' danger' : '')
                        }
                    />
                    <span
                        className={'modal-title' + (isDanger ? ' danger' : '')}
                    >
                        {state.title}
                    </span>
                </div>
                <div className="modal-body">
                    {state.message && (
                        <p className="modal-message">{state.message}</p>
                    )}
                    {state.type === 'prompt' && (
                        <input
                            ref={inputRef}
                            className="modal-input"
                            type="text"
                            value={val}
                            placeholder={state.placeholder}
                            onChange={(e) => setVal(e.target.value)}
                        />
                    )}
                </div>
                <div className="modal-actions">
                    {state.type !== 'alert' && (
                        <button className="modal-btn" onClick={cancel}>
                            {(state as any).cancelLabel || 'Cancel'}
                        </button>
                    )}
                    <button
                        className={
                            'modal-btn ' + (isDanger ? 'danger' : 'primary')
                        }
                        onClick={confirm}
                    >
                        {state.confirmLabel ||
                            (state.type === 'alert' ? 'OK' : 'Confirm')}
                    </button>
                </div>
            </div>
        </div>
    )
}
