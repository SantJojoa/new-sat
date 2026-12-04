import { IsBoolean, IsDateString, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from "class-validator";
import { MotivoNoRealizacion } from '../../common/decorators/motivo-no-realizacion.decorator';

export class SetSeguimientoIvcDto {
    @IsBoolean()
    @IsNotEmpty()
    se_realizo: boolean;

    @MotivoNoRealizacion(dto => dto.se_realizo === false)
    motivo_no_realizacion?: string;

    @IsInt()
    @Min(0)
    @IsOptional()
    num_autocomisorio?: number;

    @IsDateString()
    @IsOptional()
    fecha_autocomisorio?: string;

    @IsString()
    @IsOptional()
    @MaxLength(2000)
    observaciones?: string;
}
