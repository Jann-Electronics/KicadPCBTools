import { Solution } from './field-solver';
import { Section } from './profile';

/** solver.js is an unchanged copy of the Impedance Profiler. */
declare const solver: {
  compute(section: Section, options: { precision: 'fast' | 'normal' | 'fine' }): Solution;
};
export default solver;
