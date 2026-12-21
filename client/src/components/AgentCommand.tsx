import { Copy } from 'lucide-react';
import { copyToClipboard } from '../utils';
import { IconButton } from './ui/Controls';
import { useFeedback } from './ui/feedback-context';

export function AgentCommand({ label, value }: { label: string; value: string }) {
  const { toast } = useFeedback();
  async function copy() {
    if (await copyToClipboard(value)) toast('Скопировано', 'success');
    else toast('Выделите и скопируйте текст вручную', 'error');
  }
  return <div>
    <div className="flex items-center justify-between gap-2">
      <span>{label}</span>
      <IconButton aria-label={'Скопировать · ' + label} onClick={copy}><Copy size={16} /></IconButton>
    </div>
    <code className="block rounded-lg bg-page p-3 break-all select-all text-xs leading-relaxed">{value}</code>
  </div>;
}
