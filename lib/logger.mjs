import util from 'node:util';

const ts = () => `${new Date().toISOString()} ~ `;
const fmt = (msg) => (typeof msg === 'string' ? msg : util.inspect(msg));

const labelInfo = process.stdout.isTTY ? '\x1b[32m{info}\x1b[0m' : '{info}';
const labelError = process.stderr.isTTY ? '\x1b[31m!error!\x1b[0m' : '!error!';

function info(msg, context) {
    const parts = [labelInfo + ts() + fmt(msg)];
    if (context) parts.push(util.inspect(context));
    parts.push('');
    console.log(parts.join(''));
}

function error(err, context) {
    if (!(err instanceof Error)) err = new Error(fmt(err));
    const parts = [labelError + ts() + err.message, err.stack];
    if (context) parts.push(util.inspect(context));
    parts.push('');
    console.error(parts.join('\n'));
}

export default { info, error };
