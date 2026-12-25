import { Injectable } from '@nestjs/common';

export type LocalEmailMessage = {
  to: string;
  subject: string;
  text: string;
  token: string;
};

@Injectable()
export class LocalEmailAdapter {
  private readonly messages: LocalEmailMessage[] = [];

  async send(message: LocalEmailMessage): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('The local email adapter is disabled in production');
    }
    this.messages.push(message);
  }

  takeLatest(to: string, subject: string): LocalEmailMessage | undefined {
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const message = this.messages[index];
      if (message?.to === to && message.subject === subject)
        return this.messages.splice(index, 1)[0];
    }
    return undefined;
  }
}
