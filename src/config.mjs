// 配置层：所有密钥/会话只从 .env 读，不进代码、不进命令行、不进 git。
// Node 22 自带 process.loadEnvFile，无需 dotenv。
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const dataDir = join(root, 'data');

const envFile = join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function required(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`缺少 ${name}：复制 .env.example 为 .env 并填入`);
  return v;
}

export const config = {
  get cookie() {
    return required('DY_COOKIE');
  },
  get secUid() {
    return required('DY_SEC_UID');
  },
  get delayMs() {
    return Number(process.env.DY_DELAY_MS ?? 1200);
  },
};
