import chalk from 'chalk';
import figlet from 'figlet';

export const palette = {
    green: chalk.hex('#02e027'),
    cyan: chalk.hex('#00fff9'),
    red: chalk.hex('#ff3c00'),
    dim: chalk.hex('#a0a0a0'),
};

const { green, dim } = palette;

export function showBanner() {
    console.log('');
    console.log(green(figlet.textSync('editthisaudio', { font: 'Small' })));
    console.log(dim('  please, just edit this audio'));
    console.log(dim('  cut · fade · paste · save · in your browser'));
    console.log('');
}

export function showHelp({ defaultPort }) {
    showBanner();
    console.log(green.bold('Usage:'));
    console.log(`  editthisaudio                       ${dim('Open the editor')}`);
    console.log(`  editthisaudio ${dim('<file>')}                ${dim('Open with a file pre-loaded')}`);
    console.log(`  editthisaudio --port ${dim('<port>')}         ${dim(`Server port  (default ${defaultPort})`)}`);
    console.log(`  editthisaudio --ui-port ${dim('<port>')}      ${dim('UI port      (default same as --port)')}`);
    console.log(`  editthisaudio --no-open             ${dim('Do not open a browser tab')}`);
    console.log(`  editthisaudio --help                ${dim('Show this help')}`);
    console.log(`  editthisaudio --version             ${dim('Show version')}`);
    console.log('');
    console.log(green.bold('Supported formats:'));
    console.log(dim('  mp3, m4a, mp4, aac, wav, ogg, flac, opus, webm'));
    console.log('');
}

export function showVersion(version) {
    console.log(`${green('editthisaudio')} ${dim('v' + version)}`);
}
