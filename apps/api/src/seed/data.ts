import type { MemberInput, ProductDraftInput } from '@coopasaportes/contracts';

export const DEMO_NOTE = 'VALORES DE DEMOSTRACIÓN — configurar con reglamento real';

export function demoProducts(year: number): ProductDraftInput[] {
  const base = { currency: 'HNL' as const, effective_from: null, approval_reference: 'DEMO-ACTA-0001', required_documents: ['Copia de identidad', 'Solicitud firmada'] };
  return [
    {
      ...base, product_code: 'NORMAL', name: 'Préstamo Normal', description: `${DEMO_NOTE}. Cuotas niveladas mensuales.`,
      annual_nominal_rate: '0.12', minimum_principal: '1000.00', maximum_principal: '50000.00', minimum_installments: 3, maximum_installments: 24,
      repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'PERIODIC_PRORATA',
      late_interest: { enabled: true, annual_nominal_rate: '0.18', grace_days: 5, allow_concurrent_ordinary_interest: false },
      fees: [{ code: 'GASTO_ADMIN', name: 'Gasto administrativo (demostración)', kind: 'PERCENT', value: '0.02', base: 'PRINCIPAL', timing: 'DEDUCTED_AT_DISBURSEMENT', min_amount: '50.00', enabled: true }],
      max_active_loans_per_member: 2, guarantee_pct_of_contributions: '0.05', campaign: null},
    {
      ...base, product_code: name: 'Préstamo Rápido', description: `${DEMO_NOTE}. Plazo corto, tramitación simplificada.`,
      annual_nominal_rate: '0.18', minimum_principal: '500.00', maximum_principal: '10000.00', minimum_installments: 1, maximum_installments: 6,
      repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'PERIODIC_PRORATA',
      late_interest: { enabled: true, annual_nominal_rate: '0.24', grace_days: 3, allow_concurrent_ordinary_interest: false },
      fees: [{ code: 'GASTO_FIJO', name: 'Gasto fijo de trámite (demostración)', kind: 'FIXED', value: '100.00', base: 'PRINCIPAL', timing: 'DEDUCTED_AT_DISBURSEMENT', enabled: true }],
      max_active_loans_per_member: 1, guarantee_pct_of_contributions: '0.05', campaign: null},
    {
      ...base, product_code: name: `Préstamo aportaciones ${year}`, description: `${DEMO_NOTE}. Pago único al vencimiento de la campaña.`,
      annual_nominal_rate: '0.12', minimum_principal: '1000.00', maximum_principal: '30000.00', minimum_installments: 1, maximum_installments: 1,
      repayment_frequency: 'SINGLE', amortization_method: 'BULLET', interest_basis: 'ACT_365_FIXED',
      late_interest: { enabled: true, annual_nominal_rate: '0.18', grace_days: 0, allow_concurrent_ordinary_interest: false },
      fees: [], max_active_loans_per_member: 1, guarantee_pct_of_contributions: '0.05',
      campaign: { year, applications_open: `${year}-10-01`, applications_close: `${year}-12-01`, final_due_date: `${year}-12-15` }}];
}

/** Borradores incompletos para `--empty`: sin tasa ni límites, no se pueden activar. */
export function emptyProducts(): ProductDraftInput[] {
  return demoProducts(new Date().getUTCFullYear()).map((p) => ({
    ...p, description: 'Pendiente de configurar por la cooperativa.', annual_nominal_rate: null, minimum_principal: null, maximum_principal: null,
    minimum_installments: null, maximum_installments: null, fees: [], approval_reference: null, guarantee_pct_of_contributions: null,
    max_active_loans_per_member: null, campaign: null, late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false }}));
}

/** Socios de coopasaportes (nombres reales, en orden de la cartera) con su fecha de ingreso cuando se conoce. */
export const MEMBERS: [string, string, string | null][] = [
  ['Aleyda Lizzett', 'Romero Escobar', null], ['Víctor', 'Figueroa Guillén', null], ['Cleopatra Isabel', 'Duarte Gálvez', null],
  ['Jorge Alberto', 'Martínez Cerrato', null], ['Nely', 'Ochoa', null], ['Rony Javier', 'Alvarez', null], ['Sara Nicanor', 'Ramos Banegas', null],
  ['Nora Celeste', 'Ordóñez Torres', '2021-01-01'], ['Ana Melissa', 'Valladares Duarte', '2022-02-01'], ['Francis Vanessa', 'Valladares Duarte', '2022-02-01'],
  ['Franklin Roberto', 'Rodríguez Núñez', '2022-03-01'], ['Alba Verónica', 'Alvarado Maradiaga', '2022-04-02'], ['María Luisa', 'Ramos Banegas', '2022-07-30'],
  ['Cleotilde', 'Gálvez Martínez', '2022-07-28'], ['Alma Celeste', 'Ramos Banegas', '2022-07-30'], ['Lucía Isabel', 'Figueroa Romero', '2022-08-15'],
  ['Norma', 'Martín de Reyes', '2022-09-21'], ['Ana Julia', 'Ramos Banegas', '2022-10-24'], ['Carla Lizzeth', 'Garcés Rivera', '2022-10-24'],
  ['Rosa Elia', 'Sabillón Bustillo', '2022-12-13'], ['Marlon Eduardo', 'Torres Sierra', '2023-01-30'], ['Gicela Venuny', 'Peralta Gálvez', '2023-01-31'],
  ['Sirian Danila', 'Canelas Mayén', '2023-02-15'], ['Elizabeth', 'Posadas Cruz', '2023-03-31'], ['Lilia Janina', 'Estrada Lagos', '2023-03-08'],
  ['Sara Nicole', 'Salinas Ramos', '2023-04-28'], ['Michelle Alessandra', 'Valladares Duarte', '2023-07-27'], ['Ondina del Carmen', 'López López', '2023-08-12'],
  ['Saida Patricia', 'Ordóñez Martínez', '2023-09-12'], ['David Ricardo', 'Castillo Sabillón', '2023-09-12'], ['Alex Eduardo', 'Castillo Sabillón', '2023-09-12'],
  ['Yeni Carolina', 'Ramos Banegas', '2023-12-16'], ['Ana Ester', 'Alvarado Maradiaga', null], ['Esly Noemí', 'Alvarado Maradiaga', null],
  ['Rafael', 'Núñez Lagos', null], ['Nixon', 'Membreño Posadas', null], ['Audry Dinoska', 'Membreño Posadas', null],
  ['Elizabeth Alexa', 'Membreño Posadas', null], ['Mahli Soham', 'Membreño Posadas', null], ['Arnaldo Amílcar', 'Rodríguez Duarte', null],
  ['Jhonathan Isaac', 'Guillén', null], ['Tania Aldersy', 'Martínez Espino', null], ['Emily Nicole', 'Canales Duarte', null],
  ['Saúl Enrique', 'Ramirez', null], ['Maria Digna', 'Funes Velásquez', null], ['Catherin Eliza', 'Méndez Herrera', null],
  ['Marlon Donaldo', 'Ochoa García', null]];

/** Nombre real de la cartera; identificación, contacto y demás datos siguen siendo ficticios. */
export function demoMember(n: number): MemberInput {
  const [first, last, joined] = MEMBERS[n - 1] ?? [`Afiliado ${n}`, 'Ficticio Demo', null];
  const seq = String(n).padStart(5, '0');
  return {
    first_names: first, last_names: last, doc_type: 'DNI', doc_number: `0000-0000-${seq}`, rtn: `0000000000${seq}`.slice(-14), birth_date: null,
    nationality: 'Hondureña', occupation: 'Dato ficticio', address: 'Dirección ficticia, Tegucigalpa', department: 'Francisco Morazán', municipality: 'Distrito Central',
    phone: `9999-${String(1000 + n)}`, phone_alt: '', email: `afiliado${n}@example.invalid`, workplace: 'Empleador ficticio', declared_income: '15000.00',
    reference_name: 'Referencia ficticia', reference_phone: '9999-0000', reference_relation: 'Familiar', join_date: joined, resolution_ref: 'DEMO-ACTA-0001', kind: 'SOCIO',
    notes: 'NOMBRE DE LA CARTERA REAL — identificación y contacto ficticios', synthetic: true};
}
