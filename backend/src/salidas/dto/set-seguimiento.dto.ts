import { IsBoolean, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { MotivoNoRealizacion } from '../../common/decorators/motivo-no-realizacion.decorator';

export class SetSeguimientoDto {
    @IsBoolean()
    @IsNotEmpty()
    se_realizo: boolean;

    @MotivoNoRealizacion(dto => dto.se_realizo === false)
    motivo_no_realizacion?: string;

    @IsInt()
    @Min(0)
    @IsOptional()
    num_instituciones_asistieron?: number;

    @IsInt()
    @Min(0)
    @IsOptional()
    num_total_asistentes?: number;

    @IsNumber()
    @Min(0)
    @Max(100)
    @IsOptional()
    evaluacion_satisfaccion?: number;

    @IsString()
    @IsOptional()
    @MaxLength(2000)
    observaciones?: string;
}