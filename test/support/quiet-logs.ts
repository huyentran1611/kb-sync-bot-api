import { Logger } from '@nestjs/common';

// Import this first in a spec to keep output readable. Set TEST_LOGS=1 to see Nest logs.
if (!process.env.TEST_LOGS) Logger.overrideLogger(false);
