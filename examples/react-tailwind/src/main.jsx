import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DesignPreview } from './DesignPreview';
import './styles.css';

function App() {
  const [variant, setVariant] = useState('primary');
  const [label, setLabel] = useState("Let's start together");
  const [accent, setAccent] = useState('#c3ef72');
  const [message, setMessage] = useState('');
  const inspector = useRef(null);
  const variantSelect = useRef(null);
  const fieldClass = 'mt-2 block min-h-11 w-full rounded-lg border border-white/25 bg-[#25372f] px-3 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c3ef72]';

  return (
    <main className="mx-auto flex min-h-screen w-full flex-col items-center gap-6 bg-[#172622] px-4 py-8 sm:px-8" style={{ '--figma-color-accent-7ce0088b10': accent }}>
      <div className="flex w-full max-w-[1040px] flex-wrap items-center justify-between gap-2 text-xs text-[#bcc8c0]">
        <p>DESIGN BRIDGE / REACT + TAILWIND</p><p>Trial transfer from Figma</p>
      </div>
      <DesignPreview
        primaryVariant={variant}
        primaryLabel={label}
        onStart={() => setMessage(`Button clicked: ${label || '(no text)'}, ${variant}.`)}
        onInspect={() => { inspector.current.open = true; variantSelect.current.focus(); }}
      />
      <details ref={inspector} open className="w-full max-w-[1040px] rounded-2xl border border-white/20 p-5 text-white">
        <summary className="cursor-pointer text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-4">Try the component and tokens</summary>
        <p className="mt-3 text-sm text-[#bcc8c0]">Changes here apply to this preview. The Figma document stays the source of the design.</p>
        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          <label className="text-xs">First button variant
            <select ref={variantSelect} className={fieldClass} value={variant} onChange={event => setVariant(event.target.value)}>
              <option value="primary">Primary</option><option value="secondary">Secondary</option>
            </select>
          </label>
          <label className="text-xs">First button text
            <input className={fieldClass} value={label} maxLength={60} onChange={event => setLabel(event.target.value)} />
          </label>
          <label className="text-xs">Accent color
            <input className={`${fieldClass} cursor-pointer py-1`} type="color" value={accent} onChange={event => setAccent(event.target.value)} />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-sm text-[#bcc8c0]">{message}</p>
          <button type="button" className="min-h-11 rounded-lg px-4 text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2" onClick={() => { setVariant('primary'); setLabel("Let's start together"); setAccent('#c3ef72'); setMessage('Default values restored.'); }}>Restore default values</button>
        </div>
      </details>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
