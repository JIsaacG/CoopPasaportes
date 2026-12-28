import { useEffect, useState, type FormEvent } from 'react';
import { api, type DocumentCheck, type SealStage } from '../api/endpoints';
import { ApiException } from '../api/client';
import { formatDateTime, formatMoney, label } from '../lib/format';
import { href } from '../lib/router';
import { Alert, Button, ErrorBox, LinkButton, PageHead, SummaryLine } from '../ui/basic';
import { TextField } from '../ui/Field';

const STAGE_TEXT: Record<SealStage, string> = {
  SOLICITUD: 'Solicitud de préstamo',
  APROBACION: 'Aprobación de préstamo',
  DESEMBOLSO: 'Constancia de préstamo otorgado',
  FINIQUITO: 'Certificado de finiquito'};

/** Comprueba el código de seguridad impreso en un documento de préstamo. */
export function VerifyDocument({ initial }: { initial?: string }) {
  const [code, setCode] = useState(initial ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DocumentCheck | null>(null);
  const [error, setError] = useState<ApiException | null>(null);

  async function check(value: string) {
    if (!value.trim()) return;
    setBusy(true); setError(null); setResult(null);
    try { setResult(await api.documentVerify(value.trim())); } catch (e) { setError(ApiException.from(e)); } finally { setBusy(false); }
  }
  useEffect(() => { if (initial) void check(initial); }, [initial]);

  function submit(e: FormEvent) { e.preventDefault(); void check(code); }

  return (
    <>
      <PageHead title="Verificar un documento" subtitle="Escriba el código de verificación impreso en el documento del préstamo." />
      <div className="stack" style={{ maxWidth: 680 }}>
        <form className="card stack tight" onSubmit={submit} noValidate>
          <TextField label="Código de verificación" value={code} onChange={setCode} placeholder="XXXXX-XXXXX-XXXXX" autoComplete="off" required
            hint="Son 15 letras y números. No importa si usa mayúsculas, minúsculas, espacios o guiones." />
          <div><Button type="submit" variant="primary" size="lg" icon="shield" busy={busy} disabled={!code.trim()}>Verificar</Button></div>
        </form>
        {error && <ErrorBox error={error} />}
        {result && !result.valid && (
          <Alert tone="danger" title="Este código no pertenece a ningún documento de coopasaportes">
            Revise que lo escribió bien. Si coincide con el impreso, el documento no es auténtico o fue alterado.
          </Alert>
        )}
        {result && result.valid && (
          <div className="stack tight">
            <Alert tone="ok" title="Documento auténtico">
              El código corresponde a una <strong>{STAGE_TEXT[result.stage].toLowerCase()}</strong> emitida por el sistema. Compare estos datos con los del papel: deben ser iguales.
            </Alert>
            <div className="card stack tight">
              <SummaryLine label="Préstamo">{result.number}</SummaryLine>
              <SummaryLine label="Deudor">{result.member_name} ({result.member_code})</SummaryLine>
              <SummaryLine label="Monto">{formatMoney(result.principal)}</SummaryLine>
              <SummaryLine label="Plazo">{result.installments} cuotas</SummaryLine>
              <SummaryLine label="Solicitado">{formatDateTime(result.requested_at)}</SummaryLine>
              <SummaryLine label="Aprobado">{result.approved_at ? formatDateTime(result.approved_at) : 'Todavía no'}</SummaryLine>
              <SummaryLine label="Dinero entregado">{result.disbursed_at ? formatDateTime(result.disbursed_at) : 'Todavía no'}</SummaryLine>
              {result.closed_at && <SummaryLine label="Cancelado">{formatDateTime(result.closed_at)}{result.closed_reason ? ` · ${result.closed_reason}` : ''}</SummaryLine>}
              <SummaryLine label="Estado actual">{label(result.status)}</SummaryLine>
              <div>{result.stage === 'FINIQUITO'
                ? <LinkButton href={href(`/loans/${result.loan_id}/finiquito`)} icon="document">Ver el certificado de finiquito</LinkButton>
                : <LinkButton href={href(`/loans/${result.loan_id}/print`)} icon="document">Ver el documento actual</LinkButton>}</div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
