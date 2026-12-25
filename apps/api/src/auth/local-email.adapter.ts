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

  constructor() {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Production email adapter is not configured');
    }
  }

  async send(message: LocalEmailMessage): Promise<void> {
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
