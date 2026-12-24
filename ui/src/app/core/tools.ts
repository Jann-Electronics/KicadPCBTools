import { Type } from '@angular/core';

import type { Bridge } from './bridge';
import type { Finding } from './warnings';

import { BoardRotateArt } from '../tools/board-rotate/board-rotate-art';
import { DetachSilkscreenArt } from '../tools/detach-silkscreen/detach-silkscreen-art';
import { DifferentialPairsArt } from '../tools/differential-pairs/differential-pairs-art';
import { ProjectExporterArt } from '../tools/project-exporter/project-exporter-art';
import { ImpedanceProfilesArt } from '../tools/impedance-profiles/impedance-profiles-art';
import { LabelEditorArt } from '../tools/label-editor/label-editor-art';
import { PadRoundingArt } from '../tools/pad-rounding/pad-rounding-art';
import { RouteShieldingArt } from '../tools/route-shielding/route-shielding-art';
import { ToggleReferencesArt } from '../tools/toggle-references/toggle-references-art';
import { ViaStitchingArt } from '../tools/via-stitching/via-stitching-art';
import { ZoneCornerRoundingArt } from '../tools/zone-corner-rounding/zone-corner-rounding-art';

export interface Tool {
  id: string;
  name: string;
  description: string;
  /** Icon strokes in a 24 x 24 box. */
  glyph: string;
  /** Home page drawing: a 700 x 150 <svg> with the important part in the center. */
  art: Type<unknown>;
  load: () => Promise<Type<unknown>>;
  /** Looks for what it made before and the board no longer agrees with. */
  review?: () => Promise<(bridge: Bridge) => Promise<Finding[]>>;
}

/** To add a tool: its folder in tools/ and an entry here. */
export const TOOLS: Tool[] = [
  {
    id: 'via-stitching',
    name: 'Via Stitching',
    description: 'Fill copper zones with stitching vias.',
    glyph: 'M9.5 7a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0M19.5 7a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0M9.5 17a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0M19.5 17a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0',
    art: ViaStitchingArt,
    load: () => import('../tools/via-stitching/via-stitching').then((m) => m.ViaStitching),
    review: () => import('../shared/via-review').then((m) => m.reviewVias('via-stitching')),
  },
  {
    id: 'route-shielding',
    name: 'Route Shielding',
    description: 'Line both sides of a track with vias.',
    glyph: 'M3 15h6l6-6h6M8 7.5a1.75 1.75 0 1 1-3.5 0a1.75 1.75 0 1 1 3.5 0M13.5 4.5a1.75 1.75 0 1 1-3.5 0a1.75 1.75 0 1 1 3.5 0M14 19.5a1.75 1.75 0 1 1-3.5 0a1.75 1.75 0 1 1 3.5 0M19.5 16.5a1.75 1.75 0 1 1-3.5 0a1.75 1.75 0 1 1 3.5 0',
    art: RouteShieldingArt,
    load: () => import('../tools/route-shielding/route-shielding').then((m) => m.RouteShielding),
    review: () => import('../shared/via-review').then((m) => m.reviewVias('route-shielding')),
  },
  {
    id: 'differential-pairs',
    name: 'Differential Pairs',
    description: 'Draw both tracks of a pair at once.',
    glyph: 'M3 5h4l4 4h2l4-4h4M3 19h4l4-4h2l4 4h4',
    art: DifferentialPairsArt,
    load: () => import('../tools/differential-pairs/differential-pairs').then((m) => m.DifferentialPairs),
  },
  {
    id: 'board-rotate',
    name: 'Board Rotate',
    description: 'Level any side of the board to route it, then turn it back.',
    glyph: 'M9 7.500l7.500-2l5.500 5.500l-2 7.500l-7.500 2L7 15ZM2.500 11a9 9 0 0 1 5-7.500M4 3h4v4',
    art: BoardRotateArt,
    load: () => import('../tools/board-rotate/board-rotate').then((m) => m.BoardRotate),
  },
  {
    id: 'zone-corner-rounding',
    name: 'Zone Corner Rounding',
    description: 'Round zone corners one by one.',
    glyph: 'M4 20V5h7a9 9 0 0 1 9 9v6ZM15 4h5v5',
    art: ZoneCornerRoundingArt,
    load: () => import('../tools/zone-corner-rounding/zone-corner-rounding').then((m) => m.ZoneCornerRounding),
  },
  {
    id: 'pad-rounding',
    name: 'Pad Rounding',
    description: 'Round the corners of rectangular pads.',
    glyph: 'M3 7h7v10H3ZM17 7h1a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3h-1a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3',
    art: PadRoundingArt,
    load: () => import('../tools/pad-rounding/pad-rounding').then((m) => m.PadRounding),
  },
  {
    id: 'impedance-profiles',
    name: 'Impedance Profiles',
    description: 'Size tracks for an impedance and set it in a net class.',
    glyph: 'M3 19h18M3 14h18M5.500 14l1-5h3l1 5M13.500 14l1-5h3l1 5',
    art: ImpedanceProfilesArt,
    load: () => import('../tools/impedance-profiles/impedance-profiles').then((m) => m.ImpedanceProfiles),
    review: () => import('../tools/impedance-profiles/review').then((m) => m.review),
  },
  {
    id: 'toggle-references',
    name: 'Toggle References',
    description: 'Show or hide reference designators.',
    glyph: 'M4 4v5a2.5 2.5 0 0 0 5 0V4M13 5.5L15.5 4v7.500M8.500 15h7a3 3 0 0 1 0 6h-7a3 3 0 0 1 0-6M16.500 18a1 1 0 1 1-2 0a1 1 0 1 1 2 0',
    art: ToggleReferencesArt,
    load: () => import('../tools/toggle-references/toggle-references').then((m) => m.ToggleReferences),
  },
  {
    id: 'label-editor',
    name: 'Silkscreen Art',
    description: 'Draw labels and other silkscreen art with exact sizes, or import a logo from an SVG.',
    glyph: 'M3 7a1 1 0 0 1 1-1h11l6 6-6 6H4a1 1 0 0 1-1-1ZM7 10v4M11 10v4M7 12h4M16 12h.010',
    art: LabelEditorArt,
    load: () => import('../tools/label-editor/label-editor').then((m) => m.LabelEditor),
    review: () => import('../tools/label-editor/review').then((m) => m.review),
  },
  {
    id: 'detach-silkscreen',
    name: 'Detach Silkscreen',
    description: 'Turn component silkscreen into drawings you can edit.',
    glyph: 'M11 4H4v16h16v-7M7.500 8.500v7h4M19.500 3.500l1 1a1.400 1.400 0 0 1 0 2L14 13l-3 .500l.500-3l6-7a1.400 1.400 0 0 1 2 0',
    art: DetachSilkscreenArt,
    load: () => import('../tools/detach-silkscreen/detach-silkscreen').then((m) => m.DetachSilkscreen),
  },
  {
    id: 'project-exporter',
    name: 'Project Exporter',
    description: 'Export Gerbers, PDF, BOM, 3D and reports in one step.',
    glyph: 'M13 20H4V4h16v8M4 9h16M9.500 9v11M18.500 15v6M15.500 18l3 3l3-3',
    art: ProjectExporterArt,
    load: () => import('../tools/project-exporter/project-exporter').then((m) => m.ProjectExporter),
    review: () => import('../tools/project-exporter/review').then((m) => m.review),
  },
];

export function toolById(id: string): Tool {
  const tool = TOOLS.find((t) => t.id === id);
  if (!tool) throw new Error(`Unknown tool: ${id}`);
  return tool;
}
