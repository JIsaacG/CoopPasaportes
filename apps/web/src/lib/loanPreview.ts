import type { ProductVersion, Simulation } from '@coopasaportes/contracts';
import { DomainError, simulate as simulateLocal } from './domain';
import { friendlyMessage } from './friendly';

/** Simulación local con el motor de dominio, solo para previsualizar (el servidor es la autoridad). Devuelve un error en palabras simples. */
export function previewSimulation(product: ProductVersion, principal: string, installments: number | undefined, disbursementDate: string, firstDueDate?: string): { sim?: Simulation; error?: string } {
  try {
    return { sim: simulateLocal(product, { principal, installments, disbursementDate, firstDueDate: firstDueDate || undefined }) };
  } catch (e) {
    if (e instanceof DomainError) return { error: friendlyMessage(e.code) ?? 'Con esos datos no se puede calcular. Cambie el monto o los meses.' };
    return { error: 'Con esos datos no se puede calcular. Cambie el monto o los meses.' };
  }
}
