/** Único punto de entrada al motor financiero (solo para PREVISUALIZAR; el servidor es la autoridad). */
export {
  simulate, buildSchedule, percentToFraction, fractionToPercent, computeFees,
  validateProductForActivation, DomainError, ALGORITHM_VERSION} from '@coopasaportes/domain';
