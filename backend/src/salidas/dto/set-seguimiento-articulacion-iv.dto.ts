import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";
import { MotivoNoRealizacion } from '../../common/decorators/motivo-no-realizacion.decorator';

export class SetSeguimientoArticulacionIvDto {
    @IsBoolean()
    @IsNotEmpty()
    se_realizo_vsp: boolean;

    @MotivoNoRealizacion(dto => dto.se_realizo_vsp === false)
    motivo_no_realizacion?: string;

    @IsString()
    @IsOptional()
    @MaxLength(2000)
    observaciones?: string;
}
