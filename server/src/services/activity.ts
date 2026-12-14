// Учитываем операции до начала снимка, в том числе между двумя вызовами очереди SSH.
let active = 0;
export function beginActivity(): () => void {
  active++;
  let done = false;
  return () => {
    if (!done) active--;
    done = true;
  };
}

export async function trackActivity<T>(work: () => Promise<T>): Promise<T> {
  const release = beginActivity();
  try {
    return await work();
  } finally {
    release();
  }
}

export function hasActivity(): boolean {
  return active > 0;
}
