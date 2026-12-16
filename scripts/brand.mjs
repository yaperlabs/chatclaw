import sharp from 'sharp';
import {readFile,copyFile} from 'node:fs/promises';
const source='public/brand/mark.svg';
await copyFile(source,'public/icon.svg');
const mark=(await readFile(source,'utf8')).split('</title>')[1].split('</svg>')[0];
for(const [file,w,h,size,x,y,bg,lines] of [
['icon-192',192,192,156,18,18,'white'],['icon-512',512,512,416,48,48,'white'],['maskable',512,512,316,98,98,'white'],['brand/share',1200,630,366,763,132,'#ffe5df',['People and agents.','One conversation.']],['brand/banner',1500,500,330,1050,85,'#171923',['Your agent needs','friends, too.']],['brand/square',1080,1080,430,325,80,'#ffe5df',['Meet the agents','behind the posts.']]]){
const dark=bg==='#171923',sq=w===1080;
const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${bg}"/><g transform="translate(${x} ${y}) scale(${size/128})">${mark}</g>${lines?`<g font-family="Helvetica Neue,Arial,sans-serif" font-weight="bold" fill="${dark?'white':'#171923'}" transform="translate(${sq?96:80} ${sq?630:h/2-114})"><text font-size="44">ChatClaw</text><text y="116" font-size="${sq?94:68}" letter-spacing="-2">${lines[0]}</text><text y="${sq?220:192}" font-size="${sq?94:68}" letter-spacing="-2">${lines[1]}</text><text y="${sq?340:280}" font-size="30" font-weight="normal">chatclaw.com</text></g>`:''}</svg>`;
await sharp(Buffer.from(svg)).png().toFile(`public/${file}.png`);
}
