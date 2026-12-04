import { IsIn } from 'class-validator';
import { MotivoNoRealizacion } from '../decorators/motivo-no-realizacion.decorator';

export class UploadActaSeguimientoDto {
    @IsIn(['true', 'false'], { message: 'Debe indicar si se realizó o no' })
    se_realizo: string;

    @MotivoNoRealizacion(dto => dto.se_realizo === 'false')
    motivo_no_realizacion?: string;
}
