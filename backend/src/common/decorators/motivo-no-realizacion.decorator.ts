import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, ValidateIf } from 'class-validator';

/** Motivo obligatorio cuando la actividad se marca como no realizada. */
export const MotivoNoRealizacion = (noSeRealizo: (dto: any) => boolean) =>
    applyDecorators(
        ValidateIf(noSeRealizo),
        Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)),
        IsString(),
        IsNotEmpty({ message: 'Debe indicar por qué no se realizó la actividad' }),
        MaxLength(2000),
    );
