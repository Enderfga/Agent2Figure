export type PaletteName = 'warm_diagram' | 'semantic' | 'nmi_pastel' | 'austere' | 'showlab' | 'focus' | 'vivid';

export type VenuePresetName =
  | 'neurips'
  | 'icml'
  | 'cvpr'
  | 'eccv'
  | 'aaai'
  | 'nature_1col'
  | 'nature_2col'
  | 'slides_16_9';

/**
 * The type scale, in points as printed at the target width: panel and figure titles, node labels,
 * sublabels and captions, and small text (edge labels, badges, ticks, legend). Scripts are 70% of
 * their base (50% one level deeper), never below 5 pt.
 */
export interface TypeScaleTokens {
  title: number;
  label: number;
  sublabel: number;
  small: number;
}

/** Type scale of a figure with no venue: LaTeX's \small / \footnotesize / \scriptsize at a 10 pt body. */
export const DEFAULT_TYPE_SCALE: TypeScaleTokens = { title: 9, label: 8, sublabel: 7, small: 7 };

export interface VenuePreset {
  name: VenuePresetName;
  label: string;
  targetWidthMm: number;
  minFontPt: number;
  type: TypeScaleTokens;
}

export const VENUE_PRESETS: Record<VenuePresetName, VenuePreset> = {
  neurips: { name: 'neurips', label: 'NeurIPS / ICLR (full width)', targetWidthMm: 140, minFontPt: 7, type: DEFAULT_TYPE_SCALE },
  icml: { name: 'icml', label: 'ICML (two-column full width)', targetWidthMm: 171, minFontPt: 7, type: DEFAULT_TYPE_SCALE },
  cvpr: { name: 'cvpr', label: 'CVPR / ICCV (two-column)', targetWidthMm: 174, minFontPt: 7, type: DEFAULT_TYPE_SCALE },
  eccv: { name: 'eccv', label: 'ECCV / Springer LNCS (single column)', targetWidthMm: 122, minFontPt: 7, type: DEFAULT_TYPE_SCALE },
  aaai: { name: 'aaai', label: 'AAAI (two-column full width)', targetWidthMm: 177, minFontPt: 7, type: DEFAULT_TYPE_SCALE },
  nature_1col: {
    name: 'nature_1col',
    label: 'Nature single-column (89 mm)',
    targetWidthMm: 89,
    minFontPt: 6,
    type: { title: 7, label: 7, sublabel: 6, small: 6 },
  },
  nature_2col: {
    name: 'nature_2col',
    label: 'Nature double-column (183 mm)',
    targetWidthMm: 183,
    minFontPt: 6,
    type: { title: 7, label: 7, sublabel: 6, small: 6 },
  },
  slides_16_9: {
    name: 'slides_16_9',
    label: 'Presentation slide 16:9',
    targetWidthMm: 254,
    minFontPt: 10,
    type: { title: 16, label: 14, sublabel: 12, small: 10 },
  },
};

export interface CustomPaletteOverrides {
  primary?: string;
  trainable?: string;
  frozen?: string;
  aux?: string;
  accent?: string;
  highlight?: string;
  danger?: string;
  ink?: string;
  background?: string;
}

export type SemanticRole =
  | 'primary'
  | 'trainable'
  | 'frozen'
  | 'aux'
  | 'accent'
  | 'neutral'
  | 'muted'
  | 'highlight'
  | 'danger';

export interface RoleStyle {
  fill: string;
  fillEnd?: string;
  stroke: string;
  text: string;
  subtext: string;
  badgeFill: string;
  badgeText: string;
  /**
   * Fill of solid-emphasis shapes (solid modules and funnels, and their legend swatch): a mid tone
   * of the role that white text stays legible on. Derived from the other colors when unset (see
   * roleSolidFill); chips and step tags keep the darker `badgeFill`.
   */
  solidFill?: string;
}

/**
 * One stroke-width scale per theme: every outline in a figure takes one of these values.
 */
export interface StrokeScale {
  /** Hairlines: grid guides, inner dividers, image keylines. */
  hairline: number;
  /** Secondary marks: chips, cells, inner shapes of a primitive. */
  thin: number;
  /** Node frames and primary marks of a graphic. */
  frame: number;
  /** Emphasized frames (hero modules) and highlighted curves. */
  emphasis: number;
  /** Panel and container frames. */
  container: number;
}

/** One corner-radius scale per theme. */
export interface RadiusScale {
  /** Chips' inner shapes, token cells, image corners. */
  sm: number;
  /** Node frames. */
  md: number;
  /** Panels and containers. */
  lg: number;
}

export const DEFAULT_STROKE: StrokeScale = { hairline: 0.9, thin: 1.2, frame: 1.5, emphasis: 2.2, container: 1.3 };
export const DEFAULT_RADIUS: RadiusScale = { sm: 4, md: 8, lg: 11 };

export interface Palette {
  name: PaletteName;
  description: string;
  stroke: StrokeScale;
  radius: RadiusScale;
  background: string;
  ink: string;
  subInk: string;
  /** Plain drawing: no drop shadows, and skip connections drawn solid like any other line. */
  flat?: boolean;
  /** Slots of a cells node whose contents are covered. */
  maskedFill?: string;
  panelFill: string;
  panelStroke: string;
  panelHeaderFill: string;
  edgeDefault: string;
  edgeCond: string;
  edgeResidual: string;
  edgeLoss: string;
  edgeControl: string;
  roles: Record<SemanticRole, RoleStyle>;
}

export const PALETTES: Record<PaletteName, Palette> = {
  warm_diagram: {
    name: 'warm_diagram',
    stroke: DEFAULT_STROKE,
    radius: DEFAULT_RADIUS,
    description: 'Publication schematic palette: slate primary, indigo frozen, coral trainable, deep teal auxiliary, black ink.',
    background: '#FFFFFF',
    ink: '#000000',
    subInk: '#52606D',
    panelFill: '#FAFBFC',
    panelStroke: '#CBD2D9',
    panelHeaderFill: '#F1F5F9',
    edgeDefault: '#000000',
    edgeCond: '#D8623F',
    edgeResidual: '#2C8C8C',
    edgeLoss: '#B64342',
    edgeControl: '#627D98',
    roles: {
      primary: {
        fill: '#CAD6E0',
        fillEnd: '#BDCDDA',
        stroke: '#15445C',
        text: '#1D3341',
        subtext: '#3C586B',
        badgeFill: '#15445C',
        badgeText: '#FFFFFF',
      },
      trainable: {
        fill: '#F1DFDA',
        fillEnd: '#EBD4CD',
        stroke: '#D76445',
        text: '#512216',
        subtext: '#86402D',
        badgeFill: '#B24529',
        badgeText: '#FFFFFF',
      },
      frozen: {
        fill: '#C0C6DA',
        fillEnd: '#B3BCD8',
        stroke: '#4C6FAE',
        text: '#1B2D4C',
        subtext: '#344A74',
        badgeFill: '#4C6FAE',
        badgeText: '#FFFFFF',
      },
      aux: {
        fill: '#E4F4F3',
        fillEnd: '#D5EBEA',
        stroke: '#006261',
        text: '#003737',
        subtext: '#145E5D',
        badgeFill: '#006261',
        badgeText: '#FFFFFF',
      },
      accent: {
        fill: '#EBD8E8',
        fillEnd: '#E6CCE2',
        stroke: '#6C3966',
        text: '#43273F',
        subtext: '#6E4869',
        badgeFill: '#6C3966',
        badgeText: '#FFFFFF',
      },
      neutral: {
        fill: '#F4F6F8',
        fillEnd: '#ECEFF3',
        stroke: '#7B8794',
        text: '#1F2933',
        subtext: '#52606D',
        badgeFill: '#52606D',
        badgeText: '#FFFFFF',
      },
      muted: {
        fill: '#F8FAFC',
        fillEnd: '#F1F5F9',
        stroke: '#9AA5B1',
        text: '#3E4C59',
        subtext: '#616E7C',
        badgeFill: '#7B8794',
        badgeText: '#FFFFFF',
      },
      highlight: {
        fill: '#F7F0E9',
        fillEnd: '#EFE5DD',
        stroke: '#C48739',
        text: '#452B05',
        subtext: '#744C18',
        badgeFill: '#925C0B',
        badgeText: '#FFFFFF',
      },
      danger: {
        fill: '#F5DEDC',
        fillEnd: '#F0D3D0',
        stroke: '#B0393C',
        text: '#541F1E',
        subtext: '#8B3C3A',
        badgeFill: '#B0393C',
        badgeText: '#FFFFFF',
      },
    },
  },

  semantic: {
    name: 'semantic',
    stroke: DEFAULT_STROKE,
    radius: DEFAULT_RADIUS,
    description: 'High-contrast deep blue hero vs muted baselines and teal/green accents.',
    background: '#FFFFFF',
    ink: '#000000',
    subInk: '#4A5568',
    panelFill: '#F9FAFB',
    panelStroke: '#CBD5E0',
    panelHeaderFill: '#EDF2F7',
    edgeDefault: '#000000',
    edgeCond: '#0F4D92',
    edgeResidual: '#2F855A',
    edgeLoss: '#B64342',
    edgeControl: '#4A5568',
    roles: {
      primary: {
        fill: '#C9D6E6',
        fillEnd: '#BACDE2',
        stroke: '#004870',
        text: '#003452',
        subtext: '#005988',
        badgeFill: '#004870',
        badgeText: '#FFFFFF',
      },
      trainable: {
        fill: '#DAE6DC',
        fillEnd: '#CCDDD0',
        stroke: '#499260',
        text: '#10381E',
        subtext: '#2C5F3C',
        badgeFill: '#2C7645',
        badgeText: '#FFFFFF',
      },
      frozen: {
        fill: '#BAC8D4',
        fillEnd: '#ACBFCE',
        stroke: '#407595',
        text: '#163040',
        subtext: '#2C4F64',
        badgeFill: '#407595',
        badgeText: '#FFFFFF',
      },
      aux: {
        fill: '#E4F4F6',
        fillEnd: '#D5ECED',
        stroke: '#006469',
        text: '#00373A',
        subtext: '#0C5E63',
        badgeFill: '#006469',
        badgeText: '#FFFFFF',
      },
      accent: {
        fill: '#EAD9EE',
        fillEnd: '#E4CEE9',
        stroke: '#683D75',
        text: '#3F2746',
        subtext: '#6A4972',
        badgeFill: '#683D75',
        badgeText: '#FFFFFF',
      },
      neutral: {
        fill: '#F7FAFC',
        fillEnd: '#EDF2F7',
        stroke: '#718096',
        text: '#1A202C',
        subtext: '#4A5568',
        badgeFill: '#4A5568',
        badgeText: '#FFFFFF',
      },
      muted: {
        fill: '#FAFAFA',
        fillEnd: '#F2F2F2',
        stroke: '#A0AEC0',
        text: '#4A5568',
        subtext: '#718096',
        badgeFill: '#718096',
        badgeText: '#FFFFFF',
      },
      highlight: {
        fill: '#F6F0E9',
        fillEnd: '#EEE6DC',
        stroke: '#C18C32',
        text: '#422C03',
        subtext: '#6F4F15',
        badgeFill: '#8C5F00',
        badgeText: '#FFFFFF',
      },
      danger: {
        fill: '#F5DEDD',
        fillEnd: '#F0D3D0',
        stroke: '#AD3C40',
        text: '#551F20',
        subtext: '#8B3B3C',
        badgeFill: '#AD3C40',
        badgeText: '#FFFFFF',
      },
    },
  },

  nmi_pastel: {
    name: 'nmi_pastel',
    stroke: DEFAULT_STROKE,
    radius: DEFAULT_RADIUS,
    description: 'Calm, low-saturation Nature Machine Intelligence pastel scheme.',
    background: '#FFFFFF',
    ink: '#000000',
    subInk: '#4A4E69',
    panelFill: '#FAF9FC',
    panelStroke: '#C9CAD9',
    panelHeaderFill: '#F0EEF6',
    edgeDefault: '#000000',
    edgeCond: '#9A4D8E',
    edgeResidual: '#3D7A74',
    edgeLoss: '#B84A5E',
    edgeControl: '#6D6D91',
    roles: {
      primary: {
        fill: '#D1D3E4',
        fillEnd: '#C6C8DF',
        stroke: '#37426E',
        text: '#2A2F48',
        subtext: '#4C5274',
        badgeFill: '#37426E',
        badgeText: '#FFFFFF',
      },
      trainable: {
        fill: '#DBC0C7',
        fillEnd: '#D8B4BE',
        stroke: '#AC5271',
        text: '#4B1F2E',
        subtext: '#74394C',
        badgeFill: '#AC5271',
        badgeText: '#FFFFFF',
      },
      frozen: {
        fill: '#D7E4EE',
        fillEnd: '#C9DAE8',
        stroke: '#588CAD',
        text: '#173344',
        subtext: '#34596F',
        badgeFill: '#376E8D',
        badgeText: '#FFFFFF',
      },
      aux: {
        fill: '#E4F4F2',
        fillEnd: '#D6EBE8',
        stroke: '#22635E',
        text: '#143633',
        subtext: '#305C58',
        badgeFill: '#22635E',
        badgeText: '#FFFFFF',
      },
      accent: {
        fill: '#EADAE7',
        fillEnd: '#E4CEE0',
        stroke: '#694064',
        text: '#40293D',
        subtext: '#6A4B66',
        badgeFill: '#694064',
        badgeText: '#FFFFFF',
      },
      neutral: {
        fill: '#F4F4F8',
        fillEnd: '#EAEAF2',
        stroke: '#7E7F9A',
        text: '#22223B',
        subtext: '#4A4E69',
        badgeFill: '#5F607A',
        badgeText: '#FFFFFF',
      },
      muted: {
        fill: '#F8F8FA',
        fillEnd: '#F0F0F5',
        stroke: '#A5A6BA',
        text: '#4A4E69',
        subtext: '#6F738E',
        badgeFill: '#7E7F9A',
        badgeText: '#FFFFFF',
      },
      highlight: {
        fill: '#F6F0E9',
        fillEnd: '#EEE6DC',
        stroke: '#B68C4D',
        text: '#402D0C',
        subtext: '#6B5025',
        badgeFill: '#866225',
        badgeText: '#FFFFFF',
      },
      danger: {
        fill: '#F4DFDA',
        fillEnd: '#F0D3CD',
        stroke: '#9D4B3A',
        text: '#50231B',
        subtext: '#814437',
        badgeFill: '#9D4B3A',
        badgeText: '#FFFFFF',
      },
    },
  },

  austere: {
    name: 'austere',
    stroke: { hairline: 0.8, thin: 1.0, frame: 1.3, emphasis: 2.0, container: 1.1 },
    radius: { sm: 2, md: 4, lg: 6 },
    description: 'Restrained systems/ML paper palette: deep maroon trainable, charcoal primary and muted slate, olive and plum roles on calibrated greys.',
    background: '#FFFFFF',
    ink: '#000000',
    subInk: '#555555',
    panelFill: '#FAFAFA',
    panelStroke: '#CCCCCC',
    panelHeaderFill: '#F2F2F2',
    edgeDefault: '#000000',
    edgeCond: '#8E2434',
    edgeResidual: '#555555',
    edgeLoss: '#8E2434',
    edgeControl: '#6E6E6E',
    roles: {
      primary: {
        fill: '#C5C7C9',
        fillEnd: '#BBBEC0',
        stroke: '#343A3F',
        text: '#2B2F32',
        subtext: '#484C50',
        badgeFill: '#343A3F',
        badgeText: '#FFFFFF',
      },
      trainable: {
        fill: '#FCEDED',
        fillEnd: '#F6E2E2',
        stroke: '#862B39',
        text: '#522026',
        subtext: '#844046',
        badgeFill: '#862B39',
        badgeText: '#FFFFFF',
      },
      frozen: {
        fill: '#D7E4ED',
        fillEnd: '#C9DBE7',
        stroke: '#5D89A2',
        text: '#1B3340',
        subtext: '#39596A',
        badgeFill: '#406D86',
        badgeText: '#FFFFFF',
      },
      aux: {
        fill: '#D7D5C7',
        fillEnd: '#CECCB8',
        stroke: '#66653C',
        text: '#32311C',
        subtext: '#575639',
        badgeFill: '#66653C',
        badgeText: '#FFFFFF',
      },
      accent: {
        fill: '#E3DBE6',
        fillEnd: '#DAD1DF',
        stroke: '#63506E',
        text: '#372D3D',
        subtext: '#5E5066',
        badgeFill: '#63506E',
        badgeText: '#FFFFFF',
      },
      neutral: {
        fill: '#F7F7F7',
        fillEnd: '#EFEFEF',
        stroke: '#888888',
        text: '#1A1A1A',
        subtext: '#555555',
        badgeFill: '#666666',
        badgeText: '#FFFFFF',
      },
      muted: {
        fill: '#FBFBFB',
        fillEnd: '#F5F5F5',
        stroke: '#B0B0B0',
        text: '#4D4D4D',
        subtext: '#777777',
        badgeFill: '#888888',
        badgeText: '#FFFFFF',
      },
      highlight: {
        fill: '#F6F0E9',
        fillEnd: '#EEE6DC',
        stroke: '#B18E54',
        text: '#3E2E10',
        subtext: '#68512A',
        badgeFill: '#82632C',
        badgeText: '#FFFFFF',
      },
      danger: {
        fill: '#F5E4DF',
        fillEnd: '#F0D9D2',
        stroke: '#AC583B',
        text: '#4F2415',
        subtext: '#814430',
        badgeFill: '#AC583B',
        badgeText: '#FFFFFF',
      },
    },
  },
  showlab: {
    name: 'showlab',
    stroke: DEFAULT_STROKE,
    radius: DEFAULT_RADIUS,
    description: 'Vibrant yet disciplined institutional palette inspired by Show Lab (deep blue, coral, green and warm amber, with slate frozen and violet accent roles).',
    background: '#FFFFFF',
    ink: '#000000',
    subInk: '#52606D',
    panelFill: '#FAFBFC',
    panelStroke: '#CBD2D9',
    panelHeaderFill: '#F1F5F9',
    edgeDefault: '#000000',
    edgeCond: '#D95B5B',
    edgeResidual: '#549642',
    edgeLoss: '#C94A4A',
    edgeControl: '#3B7EC2',
    roles: {
      primary: {
        fill: '#B5C9DD',
        fillEnd: '#A5C0DB',
        stroke: '#00618E',
        text: '#00314B',
        subtext: '#005077',
        badgeFill: '#00618E',
        badgeText: '#FFFFFF',
      },
      trainable: {
        fill: '#EBCECC',
        fillEnd: '#E8C2BF',
        stroke: '#D95B5B',
        text: '#551F1F',
        subtext: '#8A3B3A',
        badgeFill: '#B73D41',
        badgeText: '#FFFFFF',
      },
      frozen: {
        fill: '#DCE4E5',
        fillEnd: '#D0DADC',
        stroke: '#35494C',
        text: '#283234',
        subtext: '#49575A',
        badgeFill: '#35494C',
        badgeText: '#FFFFFF',
      },
      aux: {
        fill: '#EEF2EC',
        fillEnd: '#E3E8E0',
        stroke: '#4A7B3B',
        text: '#1D3615',
        subtext: '#3B5D30',
        badgeFill: '#4A7B3B',
        badgeText: '#FFFFFF',
      },
      accent: {
        fill: '#E2DEEF',
        fillEnd: '#D8D3EA',
        stroke: '#695FA2',
        text: '#312C4F',
        subtext: '#564E7E',
        badgeFill: '#695FA2',
        badgeText: '#FFFFFF',
      },
      neutral: {
        fill: '#F4F6F8',
        fillEnd: '#ECEFF3',
        stroke: '#7B8794',
        text: '#1F2933',
        subtext: '#52606D',
        badgeFill: '#52606D',
        badgeText: '#FFFFFF',
      },
      muted: {
        fill: '#F8FAFC',
        fillEnd: '#F1F5F9',
        stroke: '#9AA5B1',
        text: '#3E4C59',
        subtext: '#616E7C',
        badgeFill: '#7B8794',
        badgeText: '#FFFFFF',
      },
      highlight: {
        fill: '#F3E8DF',
        fillEnd: '#ECDED1',
        stroke: '#D28830',
        text: '#462A06',
        subtext: '#764B1A',
        badgeFill: '#985900',
        badgeText: '#FFFFFF',
      },
      danger: {
        fill: '#FBE6E6',
        fillEnd: '#F7DBDA',
        stroke: '#9D2035',
        text: '#551E22',
        subtext: '#8C3A40',
        badgeFill: '#9D2035',
        badgeText: '#FFFFFF',
      },
    },
  },
  focus: {
    name: 'focus',
    flat: true,
    stroke: { hairline: 0.8, thin: 1.0, frame: 1.3, emphasis: 2.0, container: 1.0 },
    radius: { sm: 1.5, md: 3, lg: 4 },
    description: 'One idea in color: every role is a gray, and only accent (blue), and danger (red) for its opposite, carry a hue.',
    background: '#FFFFFF',
    ink: '#000000',
    subInk: '#4D4D4D',
    panelFill: '#FFFFFF',
    panelStroke: '#BDBDBD',
    panelHeaderFill: '#F2F2F2',
    edgeDefault: '#262626',
    edgeCond: '#262626',
    edgeResidual: '#262626',
    edgeLoss: '#262626',
    edgeControl: '#6E6E6E',
    roles: {
      primary: { fill: '#E4E4E4', stroke: '#4D4D4D', text: '#000000', subtext: '#4D4D4D', badgeFill: '#4D4D4D', badgeText: '#FFFFFF' },
      trainable: { fill: '#FFFFFF', stroke: '#262626', text: '#000000', subtext: '#4D4D4D', badgeFill: '#4D4D4D', badgeText: '#FFFFFF' },
      frozen: { fill: '#D2D2D2', stroke: '#6E6E6E', text: '#000000', subtext: '#4D4D4D', badgeFill: '#4D4D4D', badgeText: '#FFFFFF' },
      aux: { fill: '#F5F5F5', stroke: '#6E6E6E', text: '#000000', subtext: '#4D4D4D', badgeFill: '#4D4D4D', badgeText: '#FFFFFF' },
      accent: { fill: '#D6E6F7', stroke: '#0B62B8', text: '#083F78', subtext: '#1B5490', badgeFill: '#0B62B8', badgeText: '#FFFFFF' },
      neutral: { fill: '#FFFFFF', stroke: '#6E6E6E', text: '#000000', subtext: '#4D4D4D', badgeFill: '#4D4D4D', badgeText: '#FFFFFF' },
      muted: { fill: '#F7F7F7', stroke: '#B3B3B3', text: '#5C5C5C', subtext: '#6E6E6E', badgeFill: '#6E6E6E', badgeText: '#FFFFFF' },
      highlight: { fill: '#D6E6F7', stroke: '#0B62B8', text: '#083F78', subtext: '#1B5490', badgeFill: '#0B62B8', badgeText: '#FFFFFF' },
      danger: { fill: '#F9DCD7', stroke: '#B3301C', text: '#7A1E10', subtext: '#93301F', badgeFill: '#B3301C', badgeText: '#FFFFFF' },
    },
  },
  vivid: {
    name: 'vivid',
    flat: true,
    stroke: { hairline: 0.8, thin: 1.1, frame: 1.4, emphasis: 2.2, container: 1.0 },
    radius: { sm: 3, md: 8, lg: 12 },
    description: 'Color says what a thing is: full, clear fills in seven hues, one per kind of data, on white or lightly tinted ground.',
    background: '#FFFFFF',
    ink: '#14181F',
    subInk: '#4A5361',
    maskedFill: '#DDE1E7',
    panelFill: '#F6F7F9',
    panelStroke: '#DDE1E7',
    panelHeaderFill: '#ECEFF3',
    edgeDefault: '#14181F',
    edgeCond: '#14181F',
    edgeResidual: '#14181F',
    edgeLoss: '#B92020',
    edgeControl: '#66707E',
    roles: {
      primary: { fill: '#B5D3F5', stroke: '#2D6BB8', text: '#10305A', subtext: '#2A4F80', badgeFill: '#2B66B0', badgeText: '#FFFFFF' },
      trainable: { fill: '#FFF0C4', stroke: '#C0941B', text: '#4A3700', subtext: '#6B5210', badgeFill: '#8A6500', badgeText: '#FFFFFF' },
      frozen: { fill: '#CBBBEA', stroke: '#6544A6', text: '#2C1859', subtext: '#4A3480', badgeFill: '#6A48AE', badgeText: '#FFFFFF' },
      aux: { fill: '#C9E9C4', stroke: '#3B9150', text: '#153F20', subtext: '#2C5F39', badgeFill: '#2F7A42', badgeText: '#FFFFFF' },
      accent: { fill: '#FFC08F', stroke: '#E0641A', text: '#5E2500', subtext: '#7A3708', badgeFill: '#B84A0A', badgeText: '#FFFFFF' },
      neutral: { fill: '#FFFFFF', stroke: '#8893A3', text: '#14181F', subtext: '#4A5361', badgeFill: '#4A5361', badgeText: '#FFFFFF' },
      muted: { fill: '#F1F3F6', stroke: '#C3CAD4', text: '#5A6370', subtext: '#5F6875', badgeFill: '#66707E', badgeText: '#FFFFFF' },
      highlight: { fill: '#F8CADA', stroke: '#D14E88', text: '#5B1236', subtext: '#7C2A50', badgeFill: '#B03A6C', badgeText: '#FFFFFF' },
      danger: { fill: '#F5ABA3', stroke: '#CD2F2F', text: '#5A0E0E', subtext: '#741C1C', badgeFill: '#B92020', badgeText: '#FFFFFF' },
    },
  },
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** The color a fraction `t` of the way from `a` to `b` (in sRGB). */
export function mixHex(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

/** WCAG relative luminance of a color. */
export function relativeLuminance(hex: string): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const [r, g, b] = hexToRgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** CIE L* (perceived lightness, 0 black to 100 white) of a color: what a grayscale print keeps. */
export function lightness(hex: string): number {
  const y = relativeLuminance(hex);
  return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y;
}

/**
 * How far apart in lightness (CIE L*) two colours must be to stay apart in a grayscale print: two
 * outlines or lines by `outline`, two fills by `fill`. The laddered roles of every built-in palette
 * keep both steps, and the audit's grayscale_ambiguous check reports pairs that keep neither.
 */
export const GRAY_STEP = { outline: 7.5, fill: 4 } as const;

/**
 * Gray level (0-255) a grayscale print shows for an sRGB colour: its luminance (CIE Y, the
 * quantity L* is computed from) worked out in linear light and encoded back as sRGB. Rec. 709
 * weights applied to the gamma-encoded values instead (CSS `grayscale()`) darken saturated reds and
 * blues against greens and lose the lightness steps the palettes keep.
 */
export function printGray(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const y = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const enc = y <= 0.0031308 ? 12.92 * y : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;
  return Math.round(255 * Math.min(1, Math.max(0, enc)));
}

/** An SVG `<filter>` that draws its content as {@link printGray} does: luminance in linear light. */
export function printGrayFilter(id: string): string {
  const row = '0.2126 0.7152 0.0722 0 0';
  return `<filter id="${id}" color-interpolation-filters="linearRGB"><feColorMatrix type="matrix" values="${row} ${row} ${row} 0 0 0 1 0"/></filter>`;
}

/** WCAG contrast ratio of two colors. */
function contrast(a: string, b: string): number {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/**
 * The largest t in [0, 1] for which `ok(mixHex(from, to, t))` holds, assuming it holds at 0 and
 * fails from some point on (bisection).
 */
function furthestMix(from: string, to: string, ok: (hex: string) => boolean): string {
  if (ok(mixHex(from, to, 1))) return mixHex(from, to, 1);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mixHex(from, to, mid))) lo = mid;
    else hi = mid;
  }
  return mixHex(from, to, lo);
}

/** A solid fill darker than this lightness (L*) reads as a black slab next to the tinted boxes. */
const NEAR_BLACK_LIGHTNESS = 35;
/** Luminance a near-black solid fill is lifted to: L* 47, with white labels at 5:1 and near-white sublabels above 4.5:1. */
const SOLID_FILL_LUMINANCE = 0.16;

/**
 * The fill of a role's solid-emphasis shapes: the role's chip color, or, where that is near-black,
 * the role's darkest tone lifted toward its fill to a mid tone that white text keeps 5:1 contrast
 * on, so a solid encoder reads as the role's color, not as a slab that outweighs everything beside
 * it. Mid-tone chip colors are kept, so solid shapes of different roles stay apart in grayscale.
 */
export function roleSolidFill(rs: RoleStyle): string {
  if (rs.solidFill) return rs.solidFill;
  if (lightness(rs.badgeFill) >= NEAR_BLACK_LIGHTNESS) return rs.badgeFill;
  const dark = relativeLuminance(rs.badgeFill) < relativeLuminance(rs.stroke) ? rs.badgeFill : rs.stroke;
  return furthestMix(dark, rs.fill, (hex) => relativeLuminance(hex) <= SOLID_FILL_LUMINANCE);
}

/** A tint of `stroke` mixed toward white to the lightness of `target`, or the fixed mix `fallback` when no mix reaches it. */
function tintAtLightness(stroke: string, target: string, fallback: number): string {
  const want = lightness(target);
  if (lightness(stroke) > want - 0.5) return mixHex(stroke, '#FFFFFF', fallback);
  return furthestMix(stroke, '#FFFFFF', (hex) => lightness(hex) <= want);
}

/**
 * Derives a complete WCAG-legible RoleStyle ramp (soft fill, gradient end, crisp stroke, deep
 * text/subtext, and high-contrast solid badge) from a single paper/institution hex color. With the
 * built-in role it replaces (`base`), the fills take that role's lightness, so custom colors keep
 * the palette's lightness ladder between roles and stay apart in a grayscale print.
 */
export function deriveRoleStyle(baseHex: string, base?: RoleStyle): RoleStyle {
  const stroke = baseHex.toUpperCase();
  const fill = base ? tintAtLightness(stroke, base.fill, 0.88) : mixHex(stroke, '#FFFFFF', 0.88);
  const fillEnd = base ? tintAtLightness(stroke, base.fillEnd ?? base.fill, 0.79) : mixHex(stroke, '#FFFFFF', 0.79);
  // Text and chips darken until they read on the fill (7:1 and 4.5:1) and carry white text (4.5:1)
  const darkest = (from: string, to: string, ok: (hex: string) => boolean) => (ok(from) ? from : furthestMix(to, from, ok));
  const text = darkest(mixHex(stroke, '#0F172A', 0.56), '#0F172A', (hex) => contrast(hex, fillEnd) >= 7);
  const subtext = darkest(mixHex(stroke, '#334155', 0.34), '#0F172A', (hex) => contrast(hex, fillEnd) >= 4.5);
  const [r, g, b] = hexToRgb(stroke);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const badge = lum > 0.68 ? mixHex(stroke, '#111827', 0.32) : stroke;
  const badgeFill = darkest(badge, '#111827', (hex) => contrast(hex, '#FFFFFF') >= 4.5);
  return {
    fill,
    fillEnd,
    stroke,
    text,
    subtext,
    badgeFill,
    badgeText: '#FFFFFF',
  };
}

export function getPalette(name?: PaletteName, custom?: CustomPaletteOverrides): Palette {
  const base = PALETTES[name ?? 'showlab'] ?? PALETTES.showlab;
  if (!custom) return base;

  const roles: Record<SemanticRole, RoleStyle> = { ...base.roles };
  const roleKeys: Array<keyof CustomPaletteOverrides & SemanticRole> = [
    'primary',
    'trainable',
    'frozen',
    'aux',
    'accent',
    'highlight',
    'danger',
  ];
  for (const rk of roleKeys) {
    const hex = custom[rk];
    if (hex && /^#[0-9a-fA-F]{3,6}$/.test(hex)) {
      roles[rk] = deriveRoleStyle(hex, base.roles[rk]);
    }
  }

  return {
    ...base,
    background: custom.background ?? base.background,
    ink: custom.ink ?? base.ink,
    edgeCond: custom.trainable ?? base.edgeCond,
    edgeResidual: custom.aux ?? base.edgeResidual,
    edgeLoss: custom.danger ?? base.edgeLoss,
    roles,
  };
}
