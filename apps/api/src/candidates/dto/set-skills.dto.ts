import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

export class SetSkillsDto {
  @IsArray()
  @ArrayMaxSize(40)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  skillIds!: string[];
}
