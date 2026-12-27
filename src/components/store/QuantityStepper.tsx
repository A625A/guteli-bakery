type QuantityStepperProps = {
  name: string;
  quantity: number;
  onChange: (quantity: number) => void;
  className?: string;
};

export function QuantityStepper({
  name,
  quantity,
  onChange,
  className = '',
}: QuantityStepperProps) {
  return (
    <div
      className={`quantity-stepper ${className}`.trim()}
      role="group"
      aria-label={`Cantidad de ${name}`}
    >
      <button
        type="button"
        aria-label={`Quitar uno: ${name}`}
        onClick={() => onChange(quantity - 1)}
      >
        −
      </button>
      <span>{quantity}</span>
      <button
        type="button"
        aria-label={`Agregar uno más: ${name}`}
        disabled={quantity >= 99}
        onClick={() => onChange(quantity + 1)}
      >
        +
      </button>
    </div>
  );
}
