import { useId, useState, type ReactNode } from 'react';
import { Icon } from './icons';

export interface ControlProps { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean; 'aria-required'?: boolean }

interface FieldProps {
  label: string;
  error?: string | undefined;
  hint?: ReactNode;
  required?: boolean;
  className?: string;
  children: (p: ControlProps) => ReactNode;
}
/** Etiqueta accesible + error junto al campo. El control recibe id y aria-* por render-prop. */
export function Field({ label, error, hint, required, className, children }: FieldProps) {
  const id = useId();
  const descIds = [hint ? `${id}-h` : '', error ? `${id}-e` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`field ${className ?? ''}`}>
      <label htmlFor={id}>
        {label} {required && <span className="req" aria-hidden="true">*</span>}
        {required && <span className="sr-only"> (obligatorio)</span>}
      </label>
      {children({ id, 'aria-describedby': descIds, 'aria-invalid': error ? true : undefined, 'aria-required': required })}
      {hint && <span className="hint" id={`${id}-h`}>{hint}</span>}
      {error && <span className="err" id={`${id}-e`} role="alert"><Icon name="alert" />{error}</span>}
    </div>
  );
}

interface TextProps extends Omit<FieldProps, 'children'> {
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  inputMode?: 'decimal' | 'numeric' | 'text' | 'email' | 'tel';
  suffix?: string;
  prefix?: string;
  autoComplete?: string;
  maxLength?: number;
  min?: string;
  max?: string;
  autoFocus?: boolean;
}
export function TextField({ value, onChange, type = 'text', placeholder, disabled, inputMode, suffix, prefix, autoComplete, maxLength, min, max, autoFocus, ...f }: TextProps) {
  const [show, setShow] = useState(false);
  const isPassword = type === 'password';
  return (
    <Field {...f}>
      {(p) => {
        const input = (
          <input {...p} type={isPassword && show ? 'text' : type} value={value} placeholder={placeholder} disabled={disabled} inputMode={inputMode}
            autoComplete={autoComplete} maxLength={maxLength} min={min} max={max} autoFocus={autoFocus}
            onChange={(e) => onChange(e.target.value)} />
        );
        if (isPassword) return (
          <div className="input-affix">
            {input}
            <button type="button" className="affix reveal" onClick={() => setShow((v) => !v)} disabled={disabled}
              aria-pressed={show} aria-label={show ? 'Ocultar contraseña' : 'Mostrar contraseña'} title={show ? 'Ocultar contraseña' : 'Mostrar contraseña'}>
              <Icon name={show ? 'eyeOff' : 'eye'} />
            </button>
          </div>
        );
        return suffix || prefix ? (
          <div className={`input-affix ${prefix ? 'pre' : ''}`}>{input}<span className="affix" aria-hidden="true">{suffix ?? prefix}</span></div>
        ) : input;
      }}
    </Field>
  );
}

interface SelectProps extends Omit<FieldProps, 'children'> {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
  placeholder?: string;
}
export function SelectField({ value, onChange, options, disabled, placeholder, ...f }: SelectProps) {
  return (
    <Field {...f}>
      {(p) => (
        <select {...p} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
    </Field>
  );
}

export function TextAreaField({ value, onChange, disabled, ...f }: Omit<FieldProps, 'children'> & { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return <Field {...f}>{(p) => <textarea {...p} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />}</Field>;
}

export function Check({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}
