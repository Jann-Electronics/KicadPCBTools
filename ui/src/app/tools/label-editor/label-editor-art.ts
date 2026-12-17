import { Component } from '@angular/core';

@Component({
  selector: 'app-label-editor-art',
  template: `
    <svg class="board-art" viewBox="0 0 700 150" preserveAspectRatio="xMidYMid slice">
      <g transform="translate(350 77) scale(1.220)">
        <path fill="var(--silk)" d="M-80 -47H80L94 -33V4H-94V-33Z" />
        <path d="M0 -40V-3" stroke="var(--mask-dark)" stroke-width="3" />
        <text x="-47" y="-9">H</text>
        <text x="47" y="-9">L</text>
        <rect fill="var(--silk)" x="-41" y="13" width="82" height="30" />
        <text class="small" x="0" y="35.500">CAN</text>
      </g>
    </svg>
  `,
  styles: `
    .board-art text { fill: var(--mask-dark); font-size: 35px; font-weight: 700; }
    .board-art .small { font-size: 22px; letter-spacing: 1px; }
  `,
})
export class LabelEditorArt {}
