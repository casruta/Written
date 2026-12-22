import {
  createIcons,
  Pilcrow,
  Contrast,
  ChevronDown,
  Bold,
  List,
  ListOrdered,
  TextQuote,
  Check,
  FilePlus2,
  FolderOpen,
  Save,
  Copy,
  Printer,
  FileDown,
  FileText,
  Scan,
  Keyboard,
  Sun,
  Moon,
  Monitor,
  X,
} from 'lucide'

// Replace placeholder elements only. Never hand the buttons themselves to
// the icon renderer, so their labels, targets and keyboard behavior survive.
export function icons() {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('button[data-icon]')) {
    const placeholder = document.createElement('i')
    placeholder.dataset.icon = btn.dataset.icon
    delete btn.dataset.icon
    btn.append(placeholder)
  }
  createIcons({
    nameAttr: 'data-icon',
    icons: {
      Pilcrow,
      Contrast,
      ChevronDown,
      Bold,
      List,
      ListOrdered,
      TextQuote,
      Check,
      FilePlus2,
      FolderOpen,
      Save,
      Copy,
      Printer,
      FileDown,
      FileText,
      Scan,
      Keyboard,
      Sun,
      Moon,
      Monitor,
      X,
    },
    attrs: { 'aria-hidden': 'true', 'stroke-width': 1.8 },
  })
}
