import { PanelOperations } from './PanelOperations';
import { SyncOperations } from '../extensions/vpn/SyncOperations';
import type { Server } from '../types';

export default function OperationsView({ servers }: { servers: Server[] }) {
  return <section className="space-y-4 text-sm text-ink">
    <PanelOperations />
    <SyncOperations servers={servers} />
  </section>;
}
