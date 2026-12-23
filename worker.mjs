import {runJob} from './jobs.mjs';
import {sync} from './sync.mjs';
import {video} from './video.mjs';

await runJob(process.argv[2],{sync,video});
