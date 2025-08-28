import { Injectable } from '@nestjs/common';

@Injectable()
export class GameService {
  hello() {
    return 'GameService works!';
  }
}
