// Narrative Dialogue Overlay for Pranbhoomi: Echoes of the Black Monsoon

import { STORY_DATA, type StoryDialogueDef } from '../sim';
import { soundEngine } from '../audio/soundEngine';

export class DialogueBox {
  private el: HTMLElement;
  private speakerEl: HTMLElement;
  private textEl: HTMLElement;
  private progressEl: HTMLElement;
  private nextBtn: HTMLButtonElement;

  private activeDialogue: StoryDialogueDef | null = null;
  private lineIndex = 0;
  private onComplete: (() => void) | null = null;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'dialogue-overlay alpona-panel hidden';
    this.el.setAttribute('data-testid', 'dialogue-box');

    this.el.innerHTML = `
      <div class="dialogue-speaker serif-title"></div>
      <div class="dialogue-text"></div>
      <div class="dialogue-footer">
        <span class="dialogue-progress"></span>
        <button type="button" class="pran-btn gold" data-testid="dialogue-next-btn">
          Continue [E / Space]
        </button>
      </div>
    `;

    parent.appendChild(this.el);

    this.speakerEl = this.el.querySelector('.dialogue-speaker')!;
    this.textEl = this.el.querySelector('.dialogue-text')!;
    this.progressEl = this.el.querySelector('.dialogue-progress')!;
    this.nextBtn = this.el.querySelector('[data-testid="dialogue-next-btn"]')!;

    this.nextBtn.addEventListener('click', () => {
      this.advance();
    });
    this.el.addEventListener('click', (ev) => {
      if (ev.target !== this.nextBtn) {
        this.advance();
      }
    });
  }

  public isOpen(): boolean {
    return this.activeDialogue !== null;
  }

  public openById(dialogueId: string, onComplete?: () => void): void {
    const def = STORY_DATA.dialogues[dialogueId];
    if (!def) {
      onComplete?.();
      return;
    }
    this.openCustom(def, onComplete);
  }

  public openCustom(def: StoryDialogueDef, onComplete?: () => void): void {
    this.activeDialogue = def;
    this.lineIndex = 0;
    this.onComplete = onComplete ?? null;
    this.el.classList.remove('hidden');
    this.renderLine();
  }

  public advance(): void {
    if (!this.activeDialogue) return;
    soundEngine.playUiSelect();
    this.lineIndex += 1;
    if (this.lineIndex >= this.activeDialogue.lines.length) {
      const cb = this.onComplete;
      this.close();
      cb?.();
    } else {
      this.renderLine();
    }
  }

  public close(): void {
    this.activeDialogue = null;
    this.onComplete = null;
    this.el.classList.add('hidden');
  }

  private renderLine(): void {
    if (!this.activeDialogue) return;
    const total = this.activeDialogue.lines.length;
    this.speakerEl.textContent = this.activeDialogue.speaker;
    this.textEl.textContent = this.activeDialogue.lines[this.lineIndex] ?? '';
    this.progressEl.textContent = `Passage ${this.lineIndex + 1} of ${total}`;
    this.nextBtn.textContent =
      this.lineIndex + 1 >= total ? 'Finish [E / Space]' : 'Continue [E / Space]';
  }
}
